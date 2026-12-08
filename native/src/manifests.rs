use crate::within;
use napi::bindgen_prelude::{Error, Result};
use napi_derive::napi;
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Component, Path, PathBuf};

type Document = Map<String, Value>;

#[derive(Serialize)]
struct ResolvedManifest {
    manifest: Document,
    inputs: Vec<PathBuf>,
}

pub fn read_manifests(files: &[String], root: Option<&str>) -> Result<String> {
    let boundary = root
        .map(Boundary::new)
        .transpose()
        .map_err(Error::from_reason)?;
    let mut documents = BTreeMap::new();
    let results = files
        .iter()
        .map(|file| resolve(Path::new(file), boundary.as_ref(), &mut documents))
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(Error::from_reason)?;
    serde_json::to_string(&results).map_err(|error| Error::from_reason(error.to_string()))
}

struct Boundary {
    requested: PathBuf,
    physical: PathBuf,
}

impl Boundary {
    fn new(root: &str) -> std::result::Result<Self, String> {
        let requested = lexical(Path::new(root))?;
        let physical = canonical(&requested)?;
        Ok(Self {
            requested,
            physical,
        })
    }
}

fn lexical(path: &Path) -> std::result::Result<PathBuf, String> {
    let absolute =
        std::path::absolute(path).map_err(|error| format!("{}: {error}", path.display()))?;
    let mut result = PathBuf::new();
    for component in absolute.components() {
        match component {
            Component::ParentDir => {
                result.pop();
            }
            Component::CurDir => {}
            _ => result.push(component),
        }
    }
    Ok(result)
}

fn canonical(file: &Path) -> std::result::Result<PathBuf, String> {
    dunce::canonicalize(file).map_err(|error| format!("{}: {error}", file.display()))
}

struct Inheritance {
    requested: Option<PathBuf>,
    paths: Vec<PathBuf>,
    visited: BTreeSet<PathBuf>,
    documents: Vec<Document>,
}

impl Inheritance {
    fn new(start: &Path) -> std::result::Result<Self, String> {
        Ok(Self {
            requested: Some(lexical(start)?),
            paths: Vec::new(),
            visited: BTreeSet::new(),
            documents: Vec::new(),
        })
    }

    fn open(&mut self, boundary: Option<&Boundary>) -> std::result::Result<&Path, String> {
        let requested = self
            .requested
            .as_ref()
            .ok_or("No pending manifest source")?;
        if let Some(root) = boundary
            && !within(&root.requested, requested)
            && !within(&root.physical, requested)
        {
            return Err(format!(
                "Manifest path must stay inside the project: {}",
                requested.display()
            ));
        }
        let physical = canonical(requested)?;
        if boundary.is_some_and(|root| !within(&root.physical, &physical)) {
            return Err(format!(
                "Manifest path must stay inside the project: {}",
                physical.display()
            ));
        }
        #[cfg(windows)]
        let key = PathBuf::from(crate::identity(&physical.to_string_lossy()));
        #[cfg(not(windows))]
        let key = physical.clone();
        if !self.visited.insert(key) {
            let chain = self
                .paths
                .iter()
                .chain(std::iter::once(&physical))
                .map(|file| file.to_string_lossy())
                .collect::<Vec<_>>()
                .join(" -> ");
            return Err(format!("Circular extends chain: {chain}"));
        }
        self.requested = None;
        self.paths.push(physical);
        Ok(self.paths.last().unwrap())
    }

    fn opened(&self) -> std::result::Result<&Path, String> {
        if self.paths.len() == self.documents.len() {
            return Err("No open manifest source".into());
        }
        Ok(self.paths.last().unwrap())
    }

    fn append(&mut self, mut document: Document) -> std::result::Result<(), String> {
        let physical = self.opened()?;
        self.requested = match document.shift_remove("extends") {
            None => None,
            Some(Value::String(parent))
                if parent.starts_with("./")
                    || parent.starts_with("../")
                    || parent.starts_with(".\\")
                    || parent.starts_with("..\\") =>
            {
                Some(lexical(&physical.parent().unwrap().join(parent))?)
            }
            _ => {
                return Err(format!(
                    "Invalid extends in {}; use a relative path such as ./manifest.json",
                    physical.display()
                ));
            }
        };
        self.documents.push(document);
        Ok(())
    }

    fn finish(&mut self) -> std::result::Result<ResolvedManifest, String> {
        if self.requested.is_some()
            || self.paths.len() != self.documents.len()
            || self.paths.is_empty()
        {
            return Err("Manifest inheritance is incomplete".into());
        }
        let mut manifest = Document::new();
        for document in self.documents.drain(..).rev() {
            merge(&mut manifest, document);
        }
        Ok(ResolvedManifest {
            manifest,
            inputs: std::mem::take(&mut self.paths),
        })
    }
}

/// A parsed source shared by every project chain that refers to it.
#[napi]
pub struct ManifestDocument {
    document: Document,
}

impl ManifestDocument {
    pub fn parse(path: &Path, source: &[u8]) -> Result<Self> {
        let document = parse_document(path, source).map_err(Error::from_reason)?;
        Ok(Self { document })
    }
}

/// Drives the same inheritance walk when Node evaluates a source module.
#[napi]
pub struct ManifestChain {
    inheritance: Inheritance,
    boundary: Option<Boundary>,
}

#[napi]
impl ManifestChain {
    #[napi(constructor)]
    pub fn new(file: String, root: Option<String>, physical_root: Option<String>) -> Result<Self> {
        let boundary = match (root, physical_root) {
            (Some(requested), Some(physical)) => Some(Boundary {
                requested: PathBuf::from(requested),
                physical: PathBuf::from(physical),
            }),
            (None, None) => None,
            _ => {
                return Err(Error::from_reason(
                    "Manifest chain needs both project root paths",
                ));
            }
        };
        Ok(Self {
            inheritance: Inheritance::new(Path::new(&file)).map_err(Error::from_reason)?,
            boundary,
        })
    }

    #[napi(getter)]
    pub fn requested(&self) -> Option<String> {
        self.inheritance
            .requested
            .as_ref()
            .map(|path| path.to_string_lossy().into_owned())
    }

    #[napi]
    pub fn open(&mut self) -> Result<String> {
        self.inheritance
            .open(self.boundary.as_ref())
            .map(|path| path.to_string_lossy().into_owned())
            .map_err(Error::from_reason)
    }

    #[napi]
    pub fn append(&mut self, document: &ManifestDocument) -> Result<()> {
        self.inheritance
            .append(document.document.clone())
            .map_err(Error::from_reason)
    }

    #[napi]
    pub fn finish(&mut self) -> Result<String> {
        let result = self.inheritance.finish().map_err(Error::from_reason)?;
        serde_json::to_string(&result).map_err(|error| Error::from_reason(error.to_string()))
    }
}

fn parse_document(path: &Path, source: &[u8]) -> std::result::Result<Document, String> {
    match crate::json::parse(source) {
        Ok(Value::Object(document)) => Ok(document),
        Ok(_) => Err(format!("Manifest must be an object: {}", path.display())),
        Err(error) => Err(format!(
            "Invalid manifest JSON in {}: {error}",
            path.display()
        )),
    }
}

fn resolve(
    start: &Path,
    boundary: Option<&Boundary>,
    cached: &mut BTreeMap<PathBuf, Document>,
) -> std::result::Result<ResolvedManifest, String> {
    let mut inheritance = Inheritance::new(start)?;
    while inheritance.requested.is_some() {
        let physical = inheritance.open(boundary)?;
        let document = if let Some(document) = cached.get(physical) {
            document.clone()
        } else {
            let bytes =
                fs::read(physical).map_err(|error| format!("{}: {error}", physical.display()))?;
            let document = parse_document(physical, &bytes)?;
            cached.insert(physical.to_path_buf(), document.clone());
            document
        };
        inheritance.append(document)?;
    }
    inheritance.finish()
}

fn merge(parent: &mut Document, child: Document) {
    for (key, value) in child {
        match (parent.get_mut(&key), value) {
            (Some(Value::Object(existing)), Value::Object(object)) => merge(existing, object),
            (_, value) => {
                parent.insert(key, value);
            }
        }
    }
}

pub fn project(input: &str, strip: bool, rewrite: bool) -> Result<String> {
    let mut manifest: Document =
        serde_json::from_str(input).map_err(|error| Error::from_reason(error.to_string()))?;
    if rewrite && let Some(modules) = manifest.get_mut("modules").and_then(Value::as_array_mut) {
        for module in modules {
            if module["type"] == "script"
                && let Some(entry) = module["entry"].as_str()
                && let Some((stem, extension)) = entry.rsplit_once('.')
                && matches!(extension, "ts" | "tsx" | "mts" | "cts")
            {
                module["entry"] = Value::String(format!("{stem}.js"));
            }
        }
    }
    if strip {
        for key in [
            "$schema",
            "namespace",
            "optionalDependencies",
            "thumbnail",
            "icon",
        ] {
            manifest.shift_remove(key);
        }
        if let Some(dependencies) = manifest
            .get_mut("dependencies")
            .and_then(Value::as_array_mut)
        {
            for dependency in dependencies {
                if let Some(dependency) = dependency.as_object_mut() {
                    dependency.shift_remove("namespace");
                }
            }
        }
    }
    serde_json::to_string(&manifest).map_err(|error| Error::from_reason(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn resolves_shared_parents_and_replaces_child_arrays() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let parent = root.join("manifest.json");
        let test = root.join("manifest.test.json");
        fs::write(
            &parent,
            r#"{"header":{"uuid":"same","name":"base"},"modules":[{"type":"script"}]}"#,
        )
        .unwrap();
        fs::write(
            &test,
            r#"{"extends":"./manifest.json","header":{"name":"test"},"modules":[]}"#,
        )
        .unwrap();
        let files = [
            test.to_string_lossy().into_owned(),
            parent.to_string_lossy().into_owned(),
        ];
        let response = read_manifests(&files, root.to_str()).unwrap();
        let output: Value = serde_json::from_str(&response).unwrap();
        assert_eq!(
            output[0]["manifest"],
            json!({ "header": { "uuid": "same", "name": "test" }, "modules": [] })
        );
        assert_eq!(output[0]["inputs"].as_array().unwrap().len(), 2);
        assert_eq!(output[1]["manifest"]["modules"][0]["type"], "script");
    }

    #[test]
    fn rejects_cycles_and_project_escapes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("project");
        fs::create_dir(&root).unwrap();
        fs::write(temp.path().join("outside.json"), "{}").unwrap();
        let file = root.join("manifest.json");
        let files = [file.to_string_lossy().into_owned()];
        fs::write(&file, r#"{"extends":"./manifest.json"}"#).unwrap();
        assert!(
            read_manifests(&files, root.to_str())
                .unwrap_err()
                .reason
                .contains("Circular extends chain")
        );
        fs::write(&file, r#"{"extends":"../outside.json"}"#).unwrap();
        assert!(
            read_manifests(&files, root.to_str())
                .unwrap_err()
                .reason
                .contains("inside the project")
        );
    }

    #[test]
    fn projects_runtime_entries_and_preserves_native_dependencies() {
        let authored = json!({
            "format_version": 3,
            "namespace": "owner",
            "modules": [{ "type": "script", "entry": "scripts/main.ts" }, {"type": "data"}],
            "dependencies": [{"uuid": "dependency", "version": "1.0.0", "namespace": "peer"}],
            "optionalDependencies": [{ "uuid": "optional" }],
        });
        let result: Value =
            serde_json::from_str(&project(&authored.to_string(), true, true).unwrap()).unwrap();
        assert_eq!(
            result,
            json!({
                "format_version": 3,
                "modules": [{ "type": "script", "entry": "scripts/main.js" }, {"type": "data"}],
                "dependencies": [{ "uuid": "dependency", "version": "1.0.0" }],
            })
        );
    }
}
