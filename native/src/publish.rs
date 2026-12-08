use crate::{GeneratedFile, SourceCopy, identity, relative, within};
use std::collections::BTreeSet;
use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use tempfile::TempDir;

const OWNER_FILE: &str = ".bedrock-core-builder-owner";

pub struct Publication {
    temp: TempDir,
    destination: PathBuf,
    owned: bool,
    _lock: File,
}

pub fn stage(
    root: &Path,
    output: &str,
    source_roots: &[String],
    copies: &[SourceCopy],
    generated: &[GeneratedFile],
) -> Result<Publication, String> {
    let output = relative(output)?;
    if crate::cache::reserved_output(output) {
        return Err("Output directory overlaps the Builder cache".into());
    }
    let root = dunce::canonicalize(root).map_err(|error| error.to_string())?;
    let destination = root.join(output);
    let sources = source_roots.iter().map(PathBuf::from).collect::<Vec<_>>();
    if sources
        .iter()
        .any(|source| within(source, &destination) || within(&destination, source))
    {
        return Err(format!(
            "Output directory overlaps a source pack: {}",
            destination.display()
        ));
    }

    let mut paths = BTreeSet::new();
    paths.insert(OWNER_FILE.to_owned());
    for path in copies
        .iter()
        .map(|file| &file.output_path)
        .chain(generated.iter().map(|file| &file.output_path))
    {
        let path = relative(path)?;
        if !path.contains('/') || !paths.insert(identity(path)) {
            return Err(format!("Conflicting or unscoped published path: {path}"));
        }
    }

    let parent = prepare_parent(&root, output)?;
    let name = destination.file_name().unwrap().to_string_lossy();
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(parent.join(format!(".bedrock-core-builder-{name}.lock")))
        .map_err(|error| format!("Could not open output lock: {error}"))?;
    lock.try_lock()
        .map_err(|error| format!("Could not lock {}: {error}", destination.display()))?;

    let owned = match fs::symlink_metadata(&destination) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {
            let same_project = fs::read_to_string(destination.join(OWNER_FILE))
                .ok()
                .as_deref()
                == root.to_str();
            let empty = fs::read_dir(&destination)
                .map_err(|error| error.to_string())?
                .next()
                .is_none();
            if !same_project && !empty {
                return Err(format!(
                    "Output directory belongs to another build or has no owner file: {}",
                    destination.display()
                ));
            }
            true
        }
        Ok(_) => {
            return Err(format!(
                "Expected an output directory: {}",
                destination.display()
            ));
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(error) => return Err(format!("{}: {error}", destination.display())),
    };
    let temp = tempfile::Builder::new()
        .prefix(".bedrock-core-builder-stage-")
        .tempdir_in(&parent)
        .map_err(|error| format!("Could not stage {}: {error}", destination.display()))?;
    let snapshot = temp.path().join("next");
    fs::create_dir(&snapshot).map_err(|error| error.to_string())?;
    for file in copies {
        let source = dunce::canonicalize(&file.source_path)
            .map_err(|error| format!("{}: {error}", file.source_path))?;
        if !source.is_file() || !sources.iter().any(|root| within(root, &source)) {
            return Err(format!(
                "Pack input escaped its discovered roots: {}",
                file.source_path
            ));
        }
        let output = staged_path(&snapshot, &file.output_path)?;
        if crate::json::is_json(&output) {
            let bytes =
                fs::read(&source).map_err(|error| format!("{}: {error}", source.display()))?;
            write_json(&output, &bytes, &source)?;
        } else {
            fs::copy(source, &output).map_err(|error| format!("{}: {error}", output.display()))?;
        }
    }
    for file in generated {
        let output = staged_path(&snapshot, &file.output_path)?;
        if crate::json::is_json(&output) {
            write_json(&output, &file.contents, Path::new(&file.output_path))?;
        } else {
            fs::write(&output, &file.contents)
                .map_err(|error| format!("{}: {error}", output.display()))?;
        }
    }
    fs::write(snapshot.join(OWNER_FILE), root.to_string_lossy().as_bytes())
        .map_err(|error| error.to_string())?;

    Ok(Publication {
        temp,
        destination,
        owned,
        _lock: lock,
    })
}

impl Publication {
    pub fn directory(&self) -> PathBuf {
        self.temp.path().join("next")
    }

    pub fn commit(self) -> Result<(), String> {
        let Self {
            temp,
            destination,
            owned,
            _lock,
        } = self;
        let snapshot = temp.path().join("next");
        let previous = temp.path().join("previous");
        if owned {
            rename_snapshot(&destination, &previous).map_err(|error| {
                format!(
                    "Could not move previous output {}: {error}",
                    destination.display()
                )
            })?;
        }
        if let Err(error) = rename_snapshot(&snapshot, &destination) {
            if owned && let Err(restore_error) = rename_snapshot(&previous, &destination) {
                let recovery = temp.keep();
                return Err(format!(
                    "Could not publish {}: {error}. Restore failed: {restore_error}. Previous output: {}",
                    destination.display(),
                    recovery.join("previous").display()
                ));
            }
            return Err(format!(
                "Could not publish {}: {error}",
                destination.display()
            ));
        }
        Ok(())
    }
}

fn prepare_parent(root: &Path, output: &str) -> Result<PathBuf, String> {
    let mut parent = root.to_path_buf();
    if let Some((ancestors, _)) = output.rsplit_once('/') {
        for segment in ancestors.split('/') {
            parent.push(segment);
            match fs::create_dir(&parent) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(format!("{}: {error}", parent.display())),
            }
            let actual = dunce::canonicalize(&parent)
                .map_err(|error| format!("{}: {error}", parent.display()))?;
            if actual != parent || !actual.is_dir() {
                return Err(format!(
                    "Output directory has a redirected parent: {}",
                    parent.display()
                ));
            }
        }
    }
    Ok(parent)
}

fn staged_path(snapshot: &Path, path: &str) -> Result<PathBuf, String> {
    let path = snapshot.join(relative(path)?);
    fs::create_dir_all(path.parent().unwrap())
        .map_err(|error| format!("{}: {error}", path.display()))?;
    Ok(path)
}

fn write_json(output: &Path, contents: &[u8], source: &Path) -> Result<(), String> {
    let json = crate::json::normalize(contents)
        .map_err(|error| format!("Invalid JSON in {}: {error}", source.display()))?;
    fs::write(output, json.as_bytes()).map_err(|error| format!("{}: {error}", output.display()))
}

fn rename_snapshot(from: &Path, to: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    for delay in [15, 30, 60, 120] {
        match fs::rename(from, to) {
            Err(error) if matches!(error.raw_os_error(), Some(5 | 32 | 33)) => {
                std::thread::sleep(std::time::Duration::from_millis(delay));
            }
            result => return result,
        }
    }
    fs::rename(from, to)
}
