use crate::{GeneratedFile, SourceCopy, identity, relative, within};
use std::collections::BTreeSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, Write};
use std::path::{Path, PathBuf};
use tempfile::TempDir;

const OWNER_FILE: &str = ".bedrock-core-builder-owner";

#[napi_derive::napi(object)]
pub struct PublicationTarget {
    pub staged: String,
    pub uuid: Option<String>,
    pub directory: String,
    pub clear: Option<bool>,
    pub profile: Option<String>,
}

pub struct Publication {
    temp: TempDir,
    root: PathBuf,
    targets: Vec<(PublicationTarget, PathBuf)>,
    staged: Vec<StagedTarget>,
}

struct Destination {
    path: PathBuf,
    owned: bool,
    lock: File,
    owner: Option<OutputOwner>,
}

struct OutputOwner {
    previous: String,
    current: String,
}

struct StagedTarget {
    temp: TempDir,
    destination: Destination,
    clear: bool,
}

pub fn stage(
    root: &Path,
    source_roots: &[String],
    protected_inputs: &[String],
    copies: &[SourceCopy],
    generated: &[GeneratedFile],
    targets: Vec<PublicationTarget>,
) -> Result<Publication, String> {
    let root = canonicalize(root)?;
    let sources = source_roots.iter().map(PathBuf::from).collect::<Vec<_>>();
    let protected = protected_inputs
        .iter()
        .map(|source| {
            let path = PathBuf::from(source);
            resolve_parent(&path).unwrap_or(path)
        })
        .chain(sources.iter().cloned())
        .collect::<Vec<_>>();
    let targets = resolve_targets(&root, &protected, targets)?;

    let mut paths = BTreeSet::new();
    for path in copies
        .iter()
        .map(|file| &file.output_path)
        .chain(generated.iter().map(|file| &file.output_path))
    {
        let path = relative(path)?;
        if !paths.insert(identity(path))
            || !targets.iter().any(|(target, _)| {
                path.strip_prefix(&target.staged)
                    .is_some_and(|tail| tail.starts_with('/'))
            })
        {
            return Err(format!("Conflicting or unscoped published path: {path}"));
        }
    }

    let temp = stage_in(&std::env::temp_dir())?;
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
    Ok(Publication {
        temp,
        root,
        targets,
        staged: Vec::new(),
    })
}

impl Publication {
    pub fn directory(&self) -> PathBuf {
        self.temp.path().join("next")
    }

    pub fn stage_targets(&mut self) -> Result<(), String> {
        let snapshot = self.directory();
        for (target, path) in std::mem::take(&mut self.targets) {
            let parent = path.parent().unwrap();
            fs::create_dir_all(parent).map_err(|error| format!("{}: {error}", parent.display()))?;
            if !same_path(&canonicalize(parent)?, parent) {
                return Err(format!("Output parent changed: {}", parent.display()));
            }
            let temp = stage_in(parent)?;
            let Some(destination) = Destination::open(path, &target, &self.root)? else {
                continue;
            };
            if target.clear == Some(true) {
                self.staged.push(StagedTarget {
                    temp,
                    destination,
                    clear: true,
                });
                continue;
            }
            let source = snapshot.join(&target.staged);
            let next = temp.path().join("next");
            fs::create_dir_all(&source).map_err(|error| error.to_string())?;
            match rename_snapshot(&source, &next) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::CrossesDevices => {
                    copy_tree(&source, &next).map_err(|error| {
                        format!("Could not stage {}: {error}", destination.path.display())
                    })?;
                }
                Err(error) => {
                    return Err(format!(
                        "Could not stage {}: {error}",
                        destination.path.display()
                    ));
                }
            }
            self.staged.push(StagedTarget {
                temp,
                destination,
                clear: false,
            });
        }
        Ok(())
    }

    pub fn commit(self) -> Result<(), String> {
        if !self.targets.is_empty() {
            return Err("Outputs have not been staged".into());
        }
        let mut installed = Vec::<StagedTarget>::new();
        for mut target in self.staged {
            if let Err(error) = target.install() {
                let mut errors = vec![error];
                for mut previous in installed.into_iter().rev() {
                    if let Err(error) = previous.rollback() {
                        errors.push(error);
                    }
                }
                return Err(errors.join("\n"));
            }
            installed.push(target);
        }
        Ok(())
    }
}

impl Destination {
    fn open(
        path: PathBuf,
        target: &PublicationTarget,
        root: &Path,
    ) -> Result<Option<Self>, String> {
        let uuid = target.uuid.as_deref();
        let clear = target.clear == Some(true);
        let name = path.file_name().unwrap().to_string_lossy();
        let mut lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path.with_file_name(format!(".bedrock-core-builder-{name}.lock")))
            .map_err(|error| format!("Could not open output lock: {error}"))?;
        lock.try_lock()
            .map_err(|error| format!("Could not lock {}: {error}", path.display()))?;
        let owner = if uuid.is_none() {
            let mut previous = String::new();
            lock.read_to_string(&mut previous)
                .map_err(|error| error.to_string())?;
            let mut current = root.to_string_lossy().into_owned();
            if let Some(profile) = &target.profile {
                current.push('\0');
                current.push_str(profile);
            }
            Some(OutputOwner { previous, current })
        } else {
            None
        };
        let owned_by_profile = owner
            .as_ref()
            .is_some_and(|owner| owner.previous == owner.current);
        let internal = is_internal(target);
        if clear && !owned_by_profile && !internal {
            return Ok(None);
        }
        let generated_owned = internal
            || owner
                .as_ref()
                .is_some_and(|owner| owner.previous.split('\0').next() == root.to_str())
            || (uuid.is_none() && is_legacy_output(&path, root));
        let owned = match fs::symlink_metadata(&path) {
            Ok(metadata)
                if metadata.is_dir()
                    && !metadata.file_type().is_symlink()
                    && same_path(&canonicalize(&path)?, &path) =>
            {
                let empty = fs::read_dir(&path)
                    .map_err(|error| error.to_string())?
                    .next()
                    .is_none();
                if !empty {
                    match uuid {
                        Some(uuid)
                            if !manifest_uuid(&path)
                                .is_some_and(|previous| previous.eq_ignore_ascii_case(uuid)) =>
                        {
                            return Err(format!(
                                "Output directory already exists without the matching pack UUID: {}",
                                path.display()
                            ));
                        }
                        None if !generated_owned => {
                            return Err(format!(
                                "Generated output directory belongs to another build or has no owner file: {}",
                                path.display()
                            ));
                        }
                        _ => {}
                    }
                }
                true
            }
            Ok(_) => return Err(format!("Expected an output directory: {}", path.display())),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
            Err(error) => return Err(format!("{}: {error}", path.display())),
        };
        Ok(Some(Self {
            path,
            owned,
            lock,
            owner,
        }))
    }

    fn write_owner(&mut self, current: bool) -> std::io::Result<()> {
        if let Some(owner) = &self.owner
            && owner.previous != owner.current
        {
            let contents = if current {
                &owner.current
            } else {
                &owner.previous
            };
            self.lock.rewind()?;
            self.lock.write_all(contents.as_bytes())?;
            self.lock.set_len(contents.len() as u64)?;
        }
        Ok(())
    }
}

impl StagedTarget {
    fn install(&mut self) -> Result<(), String> {
        let path = &self.destination.path;
        let previous = self.temp.path().join("previous");
        if self.destination.owned {
            rename_snapshot(path, &previous).map_err(|error| {
                format!("Could not move previous output {}: {error}", path.display())
            })?;
        }
        if self.clear {
            return Ok(());
        }
        if let Err(error) = rename_snapshot(&self.temp.path().join("next"), path) {
            let error = format!("Could not publish {}: {error}", path.display());
            return match self.restore() {
                Ok(()) => Err(error),
                Err(restore_error) => Err(format!("{error}\n{restore_error}")),
            };
        }
        if let Err(error) = self.destination.write_owner(true) {
            let error = format!(
                "Could not record ownership of {}: {error}",
                self.destination.path.display()
            );
            return match self.rollback() {
                Ok(()) => Err(error),
                Err(restore_error) => Err(format!("{error}\n{restore_error}")),
            };
        }
        Ok(())
    }

    fn rollback(&mut self) -> Result<(), String> {
        if !self.clear {
            rename_snapshot(&self.destination.path, &self.temp.path().join("next"))
                .map_err(|error| self.recovery_error(error))?;
        }
        self.restore()?;
        self.destination
            .write_owner(false)
            .map_err(|error| self.recovery_error(error))
    }

    fn restore(&mut self) -> Result<(), String> {
        if self.destination.owned {
            rename_snapshot(&self.temp.path().join("previous"), &self.destination.path)
                .map_err(|error| self.recovery_error(error))?;
        }
        Ok(())
    }

    fn recovery_error(&mut self, error: std::io::Error) -> String {
        self.temp.disable_cleanup(true);
        format!(
            "Could not restore {}: {error}. Recovery directory: {}",
            self.destination.path.display(),
            self.temp.path().display()
        )
    }
}

fn resolve_targets(
    root: &Path,
    sources: &[PathBuf],
    targets: Vec<PublicationTarget>,
) -> Result<Vec<(PublicationTarget, PathBuf)>, String> {
    let mut resolved: Vec<(PublicationTarget, PathBuf)> = Vec::new();
    for target in targets {
        let staged = Path::new(relative(&target.staged)?);
        let path = Path::new(&target.directory);
        if target.clear == Some(true) && !path.is_dir() {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| format!("Expected an output directory: {}", path.display()))?;
        relative(name)?;
        if !path.is_absolute() {
            return Err(format!(
                "Expected an absolute output directory: {}",
                path.display()
            ));
        }
        let path = resolve_parent(path.parent().unwrap())?.join(name);
        let internal = is_internal(&target);
        if internal && !same_path(&root.join(staged), &path) {
            return Err(format!(
                "Generated output directory has a redirected parent: {}",
                path.display()
            ));
        }
        if within(&path, root)
            || (!internal && overlaps(&root.join(".bedrock-core"), &path))
            || overlaps(&root.join(crate::cache::DIRECTORY), &path)
            || sources.iter().any(|source| overlaps(source, &path))
        {
            return Err(format!(
                "Output directory overlaps project inputs: {}",
                path.display()
            ));
        }
        if resolved.iter().any(|(other, directory)| {
            overlaps(Path::new(&other.staged), staged) || overlaps(directory, &path)
        }) {
            return Err(format!("Overlapping output directory: {}", path.display()));
        }
        resolved.push((target, path));
    }
    Ok(resolved)
}

fn is_internal(target: &PublicationTarget) -> bool {
    target.uuid.is_none()
        && target.profile.is_none()
        && (target.staged == ".bedrock-core/generated"
            || target.staged.starts_with(".bedrock-core/plugin-outputs/"))
}

fn is_legacy_output(path: &Path, root: &Path) -> bool {
    path.ancestors()
        .skip(1)
        .take_while(|directory| within(root, directory))
        .any(|directory| {
            fs::read_to_string(directory.join(OWNER_FILE))
                .ok()
                .as_deref()
                == root.to_str()
        })
}

fn resolve_parent(path: &Path) -> Result<PathBuf, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => canonicalize(path),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let parent = path
                .parent()
                .ok_or_else(|| format!("{}: {error}", path.display()))?;
            Ok(resolve_parent(parent)?.join(path.file_name().unwrap()))
        }
        Err(error) => Err(format!("{}: {error}", path.display())),
    }
}

fn overlaps(left: &Path, right: &Path) -> bool {
    within(left, right) || within(right, left)
}

fn same_path(left: &Path, right: &Path) -> bool {
    within(left, right) && within(right, left)
}

fn canonicalize(path: &Path) -> Result<PathBuf, String> {
    dunce::canonicalize(path).map_err(|error| format!("{}: {error}", path.display()))
}

fn stage_in(parent: &Path) -> Result<TempDir, String> {
    tempfile::Builder::new()
        .prefix(".bedrock-core-builder-stage-")
        .tempdir_in(parent)
        .map_err(|error| format!("Could not stage output in {}: {error}", parent.display()))
}

fn manifest_uuid(path: &Path) -> Option<String> {
    let path = path.join("manifest.json");
    if !fs::symlink_metadata(&path).ok()?.is_file() {
        return None;
    }
    let source = fs::read(path).ok()?;
    let manifest = crate::json::normalize(&source).ok()?;
    let value: serde_json::Value = serde_json::from_str(&manifest).ok()?;
    value.pointer("/header/uuid")?.as_str().map(str::to_owned)
}

fn copy_tree(source: &Path, destination: &Path) -> std::io::Result<()> {
    fs::create_dir(destination)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let target = destination.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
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
