use crate::{PackLocation, identity, relative, within};
use regex_automata::meta::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use uuid::Uuid;
use walkdir::WalkDir;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceFile {
    path: String,
    absolute_path: PathBuf,
}

#[derive(Deserialize, Serialize)]
pub struct Inventory {
    id: String,
    root: PathBuf,
    files: Vec<SourceFile>,
}

#[derive(Serialize)]
pub struct Entry {
    source: String,
    output: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pack {
    id: String,
    root: PathBuf,
    kind: &'static str,
    uuid: String,
    manifest: Value,
    dependencies: Vec<String>,
    externals: BTreeSet<String>,
    files: Vec<SourceFile>,
    entries: Vec<Entry>,
}

pub fn discover(root: &Path, locations: &[PackLocation]) -> Result<Vec<Inventory>, String> {
    let root = dunce::canonicalize(root).map_err(|error| format!("{}: {error}", root.display()))?;
    let mut candidates = BTreeMap::new();
    for location in locations {
        let pattern = location
            .pattern
            .strip_prefix("./")
            .unwrap_or(&location.pattern);
        let explicit = location.id.is_some() || !pattern.contains(['*', '?', '[']);
        if explicit {
            relative(pattern)?;
            let dir = root.join(pattern);
            if !dir.is_dir() {
                return Err(format!("Missing pack directory: {}", dir.display()));
            }
            insert(&mut candidates, &root, &dir, location.id.as_deref())?;
        } else {
            if pattern.starts_with('/')
                || pattern
                    .split('/')
                    .any(|part| matches!(part, "" | "." | ".."))
                || pattern.contains([':', '\\'])
            {
                return Err(format!(
                    "Expected a project-relative pack pattern: {pattern}"
                ));
            }
            let absolute = format!(
                "{}/{}",
                glob::Pattern::escape(&root.to_string_lossy().replace('\\', "/")),
                pattern
            );
            for item in glob::glob(&absolute).map_err(|error| error.to_string())? {
                let dir = item.map_err(|error| error.to_string())?;
                if crate::json::EXTENSIONS
                    .iter()
                    .any(|ext| dir.join(format!("manifest.{ext}")).is_file())
                {
                    insert(&mut candidates, &root, &dir, None)?;
                }
            }
        }
    }

    if candidates.is_empty() {
        return Err("No pack manifests matched the configuration".into());
    }
    let mut packs = Vec::new();
    for (id, dir) in candidates.into_values() {
        if packs
            .iter()
            .any(|other: &Inventory| within(&other.root, &dir) || within(&dir, &other.root))
        {
            return Err(format!(
                "Pack {id} overlaps another pack root: {}",
                dir.display()
            ));
        }
        packs.push(inventory(id, dir)?);
    }
    Ok(packs)
}

pub fn resolve(
    inventories: Vec<Inventory>,
    mut manifests: BTreeMap<String, Value>,
) -> Result<Vec<Pack>, String> {
    let mut packs = Vec::new();
    for inventory in inventories {
        let manifest = manifests
            .remove(&inventory.id)
            .ok_or_else(|| format!("Missing resolved manifest for {}", inventory.id))?;
        packs.push(read(inventory, manifest)?);
    }
    let mut identities = BTreeMap::new();
    for pack in &packs {
        if let Some((id, _)) = identities.insert(
            pack.uuid.clone(),
            (
                pack.id.clone(),
                version(&pack.manifest["header"]["version"])?,
            ),
        ) {
            return Err(format!(
                "Pack {} and {id} use the same header UUID {}",
                pack.id, pack.uuid
            ));
        }
    }
    for pack in &mut packs {
        if let Some(optional) = pack.manifest["optionalDependencies"].as_array() {
            pack.externals.extend(
                optional
                    .iter()
                    .filter_map(|dep| dep["module_name"].as_str().map(str::to_owned)),
            );
        }
        if let Some(dependencies) = pack.manifest.get("dependencies") {
            for dep in dependencies
                .as_array()
                .ok_or_else(|| format!("Pack {} dependencies must be an array", pack.id))?
            {
                match (
                    dep.get("uuid").and_then(Value::as_str),
                    dep.get("module_name").and_then(Value::as_str),
                ) {
                    (Some(uuid), None) => {
                        let uuid = parse_uuid(uuid)?;
                        let requested = version(&dep["version"])?;
                        if let Some((id, selected_version)) = identities.get(&uuid) {
                            if &requested != selected_version || id == &pack.id {
                                return Err(format!(
                                    "Invalid local dependency from {} to {id} at {requested}",
                                    pack.id
                                ));
                            }
                            pack.dependencies.push(id.clone());
                        }
                    }
                    (None, Some(module)) if !module.is_empty() => {
                        version(&dep["version"])?;
                        pack.externals.insert(module.to_owned());
                    }
                    _ => {
                        return Err(format!(
                            "Pack {} has an invalid manifest dependency",
                            pack.id
                        ));
                    }
                }
            }
        }
    }
    Ok(packs)
}

fn insert(
    candidates: &mut BTreeMap<String, (String, PathBuf)>,
    root: &Path,
    dir: &Path,
    id: Option<&str>,
) -> Result<(), String> {
    let dir = dunce::canonicalize(dir).map_err(|error| format!("{}: {error}", dir.display()))?;
    if dir == root || !within(root, &dir) {
        return Err(format!(
            "Pack root must be inside the project: {}",
            dir.display()
        ));
    }
    let id = id
        .or_else(|| dir.file_name()?.to_str())
        .ok_or("Missing pack ID")?;
    if relative(id)? != id || id.contains('/') || id.starts_with('.') {
        return Err(format!("Invalid pack ID: {id}"));
    }
    let key = identity(id);
    if let Some((other, first)) = candidates.get(&key) {
        if first != &dir || other != id {
            return Err(format!(
                "Pack ID {id} conflicts with {other} at {}",
                first.display()
            ));
        }
    } else {
        candidates.insert(key, (id.to_owned(), dir));
    }
    Ok(())
}

fn inventory(id: String, root: PathBuf) -> Result<Inventory, String> {
    let files = WalkDir::new(&root)
        .sort_by_file_name()
        .into_iter()
        .filter_map(|entry| match entry {
            Ok(entry) if entry.file_type().is_file() || entry.file_type().is_symlink() => {
                Some(Ok(entry))
            }
            Err(error) => Some(Err(error.to_string())),
            _ => None,
        })
        .map(|entry| {
            let entry = entry?;
            if !entry.file_type().is_file() {
                return Err(format!(
                    "Pack symlink is unsupported: {}",
                    entry.path().display()
                ));
            }
            let path = entry
                .path()
                .strip_prefix(&root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            relative(&path)?;
            Ok(SourceFile {
                path,
                absolute_path: entry.into_path(),
            })
        })
        .collect::<Result<Vec<_>, String>>()?;

    Ok(Inventory { id, root, files })
}

fn read(inventory: Inventory, mut manifest: Value) -> Result<Pack, String> {
    let Inventory { id, root, files } = inventory;
    if manifest["format_version"].as_u64() != Some(3) {
        return Err(format!("Pack {id} needs manifest format_version 3"));
    }
    let uuid = parse_uuid(
        manifest["header"]["uuid"]
            .as_str()
            .ok_or_else(|| format!("Pack {id} needs a header UUID"))?,
    )?;
    let header_version = version(&manifest["header"]["version"])?;
    version(&manifest["header"]["min_engine_version"])?;
    let modules = manifest["modules"]
        .as_array_mut()
        .ok_or_else(|| format!("Pack {id} needs a modules array"))?;
    let mut behavior = false;
    let mut resources = false;
    let mut entries = Vec::new();
    let mut outputs = BTreeSet::new();
    for module in modules {
        parse_uuid(
            module["uuid"]
                .as_str()
                .ok_or_else(|| format!("Pack {id} has a module without a UUID"))?,
        )?;
        if module["version"].is_null() {
            module["version"] = Value::String(header_version.clone());
        } else {
            version(&module["version"])?;
        }
        match module["type"].as_str() {
            Some("resources") => resources = true,
            Some("data") => behavior = true,
            Some("script") => {
                behavior = true;
                let entry = script(&id, module, &files)?;
                if !outputs.insert(identity(&entry.output)) {
                    return Err(format!(
                        "Pack {id} has conflicting script output {}",
                        entry.output
                    ));
                }
                entries.push(entry);
            }
            _ => return Err(format!("Pack {id} has an unsupported manifest module type")),
        }
    }
    let kind = match (behavior, resources) {
        (true, false) => "behavior",
        (false, true) => "resource",
        _ => return Err(format!("Pack {id} must be a behavior or resource pack")),
    };
    Ok(Pack {
        id,
        root,
        kind,
        uuid,
        manifest,
        files,
        entries,
        dependencies: Vec::new(),
        externals: BTreeSet::new(),
    })
}

fn script(id: &str, module: &mut Value, files: &[SourceFile]) -> Result<Entry, String> {
    let source = module["entry"]
        .as_str()
        .ok_or_else(|| format!("Pack {id} script module needs an entry"))?
        .to_owned();
    if relative(&source)? != source || !source.starts_with("scripts/") {
        return Err(format!(
            "Pack {id} script entry must be inside scripts/: {source}"
        ));
    }
    let (stem, extension) = source
        .rsplit_once('.')
        .ok_or_else(|| format!("Pack {id} script entry needs a file extension: {source}"))?;
    if !matches!(extension, "ts" | "tsx" | "mts" | "cts" | "js")
        || (matches!(extension, "ts" | "mts" | "cts") && stem.ends_with(".d"))
    {
        return Err(format!(
            "Pack {id} has an unsupported script entry: {source}"
        ));
    }
    if !files.iter().any(|file| file.path == source) {
        return Err(format!("Pack {id} script entry does not exist: {source}"));
    }
    let output = format!("{stem}.js");
    if output != source
        && files
            .iter()
            .any(|file| identity(&file.path) == identity(&output))
    {
        return Err(format!(
            "Pack {id} script output collides with authored file: {output}"
        ));
    }
    if module["language"].as_str() != Some("javascript") {
        return Err(format!(
            "Pack {id} script module must use language javascript: {source}"
        ));
    }
    Ok(Entry { source, output })
}

fn parse_uuid(input: &str) -> Result<String, String> {
    match Uuid::parse_str(input) {
        Ok(id) if id.to_string().eq_ignore_ascii_case(input) => Ok(id.to_string()),
        _ => Err(format!("Invalid pack UUID: {input}")),
    }
}

fn version(value: &Value) -> Result<String, String> {
    static SEMVER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$")
            .expect("static manifest version pattern")
    });
    let text = value.as_str().unwrap_or_default();
    let release = text.split_once('+').map_or(text, |(release, _)| release);
    let invalid_prerelease = release.split_once('-').is_some_and(|(_, prerelease)| {
        prerelease.split('.').any(|identifier| {
            identifier.len() > 1
                && identifier.starts_with('0')
                && identifier.bytes().all(|byte| byte.is_ascii_digit())
        })
    });
    if !SEMVER.is_match(text) || invalid_prerelease {
        return Err(format!("Invalid manifest version: {value}"));
    }
    Ok(text.to_owned())
}
