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
}

#[napi]
pub fn watch_stamp(root: String, outputs: Vec<String>) -> String {
    let root = Path::new(&root);
    let cache = root.join(crate::cache::DIRECTORY);
    let outputs = outputs.into_iter().map(PathBuf::from).collect::<Vec<_>>();
    let entries = WalkDir::new(root).sort_by_file_name().into_iter();
    let mut stamp = DefaultHasher::new();
    for entry in entries.filter_entry(|entry| {
        entry.depth() == 0
            || (!internal(entry.path())
                && !crate::within(&cache, entry.path())
                && !outputs
                    .iter()
                    .any(|output| crate::within(output, entry.path())))
    }) {
        match entry {
            Ok(entry) => {
                if entry.depth() > 0
                    && entry.file_type().is_dir()
                    && crate::within(entry.path(), &cache)
                {
                    continue;
                }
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
        let stage = root.join("output/.bedrock-core-builder-stage-012abc");
        let legacy_lock = root.join("output/.bedrock-core-builder-packs.lock");
        fs::create_dir_all(&output).unwrap();
        let stamp = || {
            watch_stamp(
                root.to_string_lossy().into_owned(),
                [&output, &stage, &legacy_lock]
                    .map(|path| path.to_string_lossy().into_owned())
                    .to_vec(),
            )
        };

        let initial = stamp();
        fs::write(output.join("manifest.json"), "{}").unwrap();
        let cache = root.join(crate::cache::DIRECTORY);
        fs::create_dir_all(&cache).unwrap();
        fs::write(cache.join("record.entry"), "cached").unwrap();
        fs::create_dir(&stage).unwrap();
        fs::write(&legacy_lock, "").unwrap();
        assert_eq!(initial, stamp());

        let same_name = root.join(".bedrock-core-builder-stage-012abc");
        fs::create_dir(&same_name).unwrap();
        assert_ne!(initial, stamp());
        fs::remove_dir(same_name).unwrap();
        let other_lock = root.join("output/.bedrock-core-builder-different.lock");
        fs::write(&other_lock, "").unwrap();
        assert_ne!(initial, stamp());
        fs::remove_file(other_lock).unwrap();

        let sibling = cache.with_file_name("other.txt");
        fs::write(&sibling, "observed").unwrap();
        assert_ne!(initial, stamp());
        fs::remove_file(sibling).unwrap();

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
