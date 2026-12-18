mod cache;
pub use cache::fingerprint_input;
mod declarations;
pub use declarations::index_declarations;
mod graph;
mod hooks;
mod json;
mod manifests;
mod packs;
mod publish;
mod watch;

use globset::{GlobBuilder, GlobSet, GlobSetBuilder};
use napi::bindgen_prelude::{Buffer, Error, Result};
use napi_derive::napi;
use publish::PublicationTarget;
use std::path::Path;

#[napi(object)]
pub struct PackInput {
    pub id: String,
    pub input: String,
}

#[napi(object)]
pub struct SourceCopy {
    pub output_path: String,
    pub source_path: String,
}

#[napi(object)]
pub struct GeneratedFile {
    pub output_path: String,
    pub contents: Buffer,
}

#[napi]
pub fn normalize_json(bytes: Buffer, path: String) -> Result<String> {
    json::normalize(&bytes)
        .map(std::borrow::Cow::into_owned)
        .map_err(|error| Error::from_reason(format!("Invalid JSON in {path}: {error}")))
}

#[napi]
pub fn discover(root: String, inputs: Vec<PackInput>) -> Result<String> {
    let packs = packs::discover(Path::new(&root), &inputs).map_err(Error::from_reason)?;
    serde_json::to_string(&packs).map_err(|error| Error::from_reason(error.to_string()))
}

#[napi]
pub fn resolve_packs(inventory: String, manifests: String) -> Result<String> {
    let decode_error = |error: serde_json::Error| Error::from_reason(error.to_string());
    let packs = packs::resolve(
        serde_json::from_str(&inventory).map_err(decode_error)?,
        serde_json::from_str(&manifests).map_err(decode_error)?,
    )
    .map_err(Error::from_reason)?;
    serde_json::to_string(&packs).map_err(decode_error)
}

#[napi]
pub fn read_manifests(files: Vec<String>, root: Option<String>) -> Result<String> {
    manifests::read_manifests(&files, root.as_deref())
}

#[napi]
pub fn parse_manifest_document(
    path: String,
    source: Buffer,
) -> Result<manifests::ManifestDocument> {
    manifests::ManifestDocument::parse(Path::new(&path), &source)
}

#[napi]
pub fn project_manifest(manifest: String, strip: bool, rewrite: bool) -> Result<String> {
    manifests::project(&manifest, strip, rewrite)
}

fn compile_globs(patterns: Vec<String>) -> Result<GlobSet> {
    let mut builder = GlobSetBuilder::new();
    for pattern in patterns {
        let glob = GlobBuilder::new(&pattern)
            .literal_separator(true)
            .build()
            .map_err(|error| Error::from_reason(error.to_string()))?;
        builder.add(glob);
    }
    builder
        .build()
        .map_err(|error| Error::from_reason(error.to_string()))
}

#[napi]
pub struct FileMatcher {
    include: GlobSet,
    exclude: Option<GlobSet>,
}

#[napi]
impl FileMatcher {
    #[napi(constructor)]
    pub fn new(include: Vec<String>, exclude: Option<Vec<String>>) -> Result<Self> {
        Ok(Self {
            include: compile_globs(include)?,
            exclude: exclude.map(compile_globs).transpose()?,
        })
    }

    #[napi]
    pub fn matches(&self, path: String) -> bool {
        self.include.is_match(&path) && !self.exclude.as_ref().is_some_and(|set| set.is_match(path))
    }
}

#[napi]
pub fn match_files(
    paths: Vec<String>,
    include: Vec<String>,
    scope: Option<Vec<String>>,
) -> Result<Vec<String>> {
    let include = compile_globs(include)?;
    let scope = scope.map(compile_globs).transpose()?;
    Ok(paths
        .into_iter()
        .filter(|path| {
            include.is_match(path) && scope.as_ref().is_none_or(|set| set.is_match(path))
        })
        .collect())
}

#[napi]
pub struct StagedPublication {
    output: Option<publish::Publication>,
}

#[napi]
impl StagedPublication {
    #[napi(getter)]
    pub fn directory(&self) -> Result<String> {
        self.output
            .as_ref()
            .map(|snapshot| snapshot.directory().to_string_lossy().into_owned())
            .ok_or_else(|| Error::from_reason("Build snapshot is no longer staged"))
    }

    #[napi]
    pub fn seal(&mut self) -> Result<()> {
        self.output
            .as_mut()
            .ok_or_else(|| Error::from_reason("Build snapshot is no longer staged"))?
            .seal()
            .map_err(Error::from_reason)
    }

    #[napi]
    pub fn stage_targets(&mut self) -> Result<()> {
        self.output
            .as_mut()
            .ok_or_else(|| Error::from_reason("Build snapshot is no longer staged"))?
            .stage_targets()
            .map_err(Error::from_reason)
    }

    #[napi(getter)]
    pub fn work_paths(&self) -> Result<Vec<String>> {
        let output = self
            .output
            .as_ref()
            .ok_or_else(|| Error::from_reason("Build snapshot is no longer staged"))?;
        Ok(output
            .work_paths()
            .map(|path| path.to_string_lossy().into_owned())
            .collect())
    }

    #[napi(getter)]
    pub fn destinations(&self) -> Result<Vec<String>> {
        let output = self
            .output
            .as_ref()
            .ok_or_else(|| Error::from_reason("Build snapshot is no longer staged"))?;
        Ok(output
            .destinations()
            .map(|path| path.to_string_lossy().into_owned())
            .collect())
    }

    #[napi]
    pub fn commit(&mut self) -> Result<()> {
        self.output
            .take()
            .ok_or_else(|| Error::from_reason("Build snapshot is no longer staged"))?
            .commit()
            .map_err(Error::from_reason)
    }

    #[napi]
    pub fn discard(&mut self) {
        self.output.take();
    }
}

#[napi]
pub fn stage_publication(
    root: String,
    source_roots: Vec<String>,
    protected_inputs: Vec<String>,
    copies: Vec<SourceCopy>,
    generated: Vec<GeneratedFile>,
    targets: Vec<PublicationTarget>,
    lock_key: napi::bindgen_prelude::Function<'_, String, String>,
) -> Result<StagedPublication> {
    let output = publish::stage(
        Path::new(&root),
        &source_roots,
        &protected_inputs,
        &copies,
        &generated,
        targets,
        |path| lock_key.call(path).map_err(|error| error.to_string()),
    )
    .map_err(Error::from_reason)?;
    Ok(StagedPublication {
        output: Some(output),
    })
}

fn relative(value: &str) -> std::result::Result<&str, String> {
    let path = value.strip_prefix("./").unwrap_or(value);
    let valid = !path.is_empty()
        && path.split('/').all(|segment| {
            let stem = segment.split('.').next().unwrap().to_ascii_uppercase();
            let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                || ["COM", "LPT"].iter().any(|prefix| {
                    stem.strip_prefix(prefix).is_some_and(|number| {
                        matches!(
                            number,
                            "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"
                        )
                    })
                });
            !segment.is_empty()
                && segment != "."
                && segment != ".."
                && !segment.ends_with(['.', ' '])
                && !segment.chars().any(|ch| {
                    ch.is_control() || matches!(ch, '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
                })
                && !reserved
        });
    valid
        .then_some(path)
        .ok_or_else(|| format!("Expected a portable relative path: {value}"))
}

fn identity(value: &str) -> String {
    value.replace('\\', "/").to_lowercase()
}

#[cfg(not(windows))]
fn within(parent: &Path, path: &Path) -> bool {
    path.starts_with(parent)
}

#[cfg(windows)]
fn within(parent: &Path, path: &Path) -> bool {
    let parent = identity(&parent.to_string_lossy());
    let path = identity(&path.to_string_lossy());
    path == parent
        || path
            .strip_prefix(parent.trim_end_matches('/'))
            .is_some_and(|tail| tail.starts_with('/'))
}
