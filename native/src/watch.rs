use napi_derive::napi;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

fn internal(path: &Path) -> bool {
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    name == ".git"
        || name == crate::cache::DIRECTORY
        || name.starts_with(".bedrock-core-builder-stage-")
        || (name.starts_with(".bedrock-core-builder-") && name.ends_with(".lock"))
}

#[napi]
pub fn watch_stamp(root: String, outputs: Vec<String>) -> String {
    let outputs = outputs.into_iter().map(PathBuf::from).collect::<Vec<_>>();
    let entries = WalkDir::new(root).sort_by_file_name().into_iter();
    let mut stamp = DefaultHasher::new();
    for entry in entries.filter_entry(|entry| {
        entry.depth() == 0
            || (!internal(entry.path())
                && !outputs
                    .iter()
                    .any(|output| crate::within(output, entry.path())))
    }) {
        match entry {
            Ok(entry) => {
                entry.path().hash(&mut stamp);
                entry.file_type().hash(&mut stamp);
                if !entry.file_type().is_dir() {
                    entry
                        .metadata()
                        .ok()
                        .map(|meta| (meta.len(), meta.modified().ok(), meta.created().ok()))
                        .hash(&mut stamp);
                }
            }
            Err(error) => error.path().hash(&mut stamp),
        }
    }
    format!("{:016x}", stamp.finish())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn stamps_source_membership_and_ignores_builder_writes() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path();
        let output = root.join("output/packs");
        fs::create_dir_all(&output).unwrap();
        let stamp = || {
            watch_stamp(
                root.to_string_lossy().into_owned(),
                vec![output.to_string_lossy().into_owned()],
            )
        };

        let initial = stamp();
        fs::write(output.join("manifest.json"), "{}").unwrap();
        fs::create_dir(root.join(crate::cache::DIRECTORY)).unwrap();
        fs::create_dir(root.join("output/.bedrock-core-builder-stage-1")).unwrap();
        fs::write(root.join("output/.bedrock-core-builder-packs.lock"), "").unwrap();
        assert_eq!(initial, stamp());

        let source = root.join("output/source.ts");
        fs::write(&source, "a").unwrap();
        let added = stamp();
        assert_ne!(initial, added);
        fs::write(&source, "longer").unwrap();
        assert_ne!(added, stamp());
        fs::remove_file(source).unwrap();
        assert_eq!(initial, stamp());
    }
}
