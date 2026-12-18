mod eval;
mod parse;

use napi::{
    Env, Task,
    bindgen_prelude::{AsyncTask, Error, Result},
};
use napi_derive::napi;
use oxc_resolver::{
    ResolveContext, ResolveOptions, Resolver, TsconfigDiscovery, TsconfigOptions,
    TsconfigReferences,
};
use parse::Module;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, VecDeque},
    path::{Path, PathBuf},
};

#[napi(object)]
pub struct DiscoveryOptions {
    pub root: String,
    pub pack_root: String,
    pub entries: Vec<String>,
    pub tsconfig: Option<String>,
    pub extensions: Vec<String>,
    pub transformed: HashMap<String, String>,
}

#[napi(object)]
pub struct CallSite {
    pub id: u32,
    pub file: String,
    pub line: u32,
    pub column: u32,
    pub argument_count: u32,
}

#[napi(object)]
#[derive(Clone)]
pub struct DiscoveryInputs {
    pub snapshots: HashMap<String, String>,
    pub files: Vec<String>,
    pub missing: Vec<String>,
    pub configs: Vec<String>,
}

#[napi]
pub struct DeclarationIndex {
    modules: BTreeMap<PathBuf, Module>,
    calls: Vec<(PathBuf, usize)>,
    matches: HashMap<(String, String), Vec<usize>>,
    inputs: DiscoveryInputs,
}

fn path_string(path: &Path) -> String {
    dunce::simplified(path).to_string_lossy().into_owned()
}

fn strings(paths: BTreeSet<PathBuf>) -> Vec<String> {
    paths.iter().map(|p| path_string(p)).collect()
}

fn build(options: &DiscoveryOptions) -> Result<DeclarationIndex> {
    let root = Path::new(&options.root);
    let pack = Path::new(&options.pack_root);
    let tsconfig = options
        .tsconfig
        .as_ref()
        .map_or(TsconfigDiscovery::Auto, |file| {
            TsconfigDiscovery::Manual(TsconfigOptions {
                config_file: file.into(),
                references: TsconfigReferences::Auto,
            })
        });
    let resolver = Resolver::new(ResolveOptions {
        tsconfig: Some(tsconfig),
        extensions: options.extensions.clone(),
        extension_alias: vec![
            (
                ".js".into(),
                vec![".js".into(), ".ts".into(), ".tsx".into()],
            ),
            (".mjs".into(), vec![".mjs".into(), ".mts".into()]),
            (".cjs".into(), vec![".cjs".into(), ".cts".into()]),
        ],
        main_fields: vec!["module".into(), "main".into()],
        condition_names: vec!["import".into(), "default".into()],
        ..Default::default()
    });
    let mut pending = VecDeque::from_iter(options.entries.iter().map(PathBuf::from));
    let mut modules = BTreeMap::new();
    let mut calls = Vec::new();
    let mut matches = HashMap::<_, Vec<usize>>::new();
    let mut files = BTreeSet::new();
    let mut snapshots = HashMap::new();
    let mut missing = BTreeSet::new();
    let mut configs = BTreeSet::new();

    while let Some(file) = pending.pop_front() {
        if modules.contains_key(&file) {
            continue;
        }
        let code;
        let source = if let Some(text) = options.transformed.get(&path_string(&file)) {
            text.as_str()
        } else {
            code = std::fs::read_to_string(&file)
                .map_err(|error| Error::from_reason(format!("{}: {error}", file.display())))?;
            if let Ok(digest) = crate::cache::source_digest(&file, code.as_bytes()) {
                snapshots.insert(path_string(&file), digest);
            }
            &code
        };
        let mut module = parse::parse(&file, source)
            .map_err(|error| Error::from_reason(format!("{}: {error}", file.display())))?;
        files.insert(file.clone());
        let parent = file
            .parent()
            .ok_or_else(|| Error::from_reason("Expected absolute script path"))?;
        let config = resolver
            .find_tsconfig(&file)
            .map_err(|e| Error::from_reason(e.to_string()))?;
        if let Some(ts) = config.as_ref() {
            configs.insert(ts.path().to_owned());
        }
        if options.tsconfig.is_none() {
            for dir in parent
                .ancestors()
                .take_while(|dir| dir.starts_with(root) || dir.starts_with(pack))
            {
                let candidate = dir.join("tsconfig.json");
                if candidate.is_file() {
                    configs.insert(candidate);
                    break;
                }
                missing.insert(candidate);
            }
        }
        let mut ctx = ResolveContext::default();
        for spec in &module.sources {
            if module.links.contains_key(spec) {
                continue;
            }
            // Package imports identify the API. Only follow authored source edges.
            if !spec.starts_with('.')
                && !Path::new(spec).is_absolute()
                && !spec.starts_with('#')
                && config
                    .as_ref()
                    .is_none_or(|ts| ts.resolve_path_alias_or_base_url(spec).is_empty())
            {
                continue;
            }
            let resolved = resolver.resolve_with_context(parent, spec, config.as_deref(), &mut ctx);
            let Ok(resolved) = resolved else {
                if spec.starts_with('.') {
                    return Err(Error::from_reason(format!(
                        "{}: cannot resolve {spec}",
                        file.display()
                    )));
                }
                continue;
            };
            let target = dunce::simplified(resolved.path());
            if (!target.starts_with(root) && !target.starts_with(pack))
                || target.components().any(|c| c.as_os_str() == "node_modules")
                || (!crate::json::is_json(target)
                    && oxc_span::SourceType::from_path(target).is_err())
            {
                continue;
            }
            module.links.insert(spec.clone(), target.to_owned());
            pending.push_back(target.to_owned());
        }
        files.extend(ctx.file_dependencies);
        missing.extend(ctx.missing_dependencies);
        for (i, call) in module.calls.iter().enumerate() {
            matches
                .entry((call.from.clone(), call.imported.clone()))
                .or_default()
                .push(calls.len());
            calls.push((file.clone(), i));
        }
        modules.insert(file, module);
    }
    Ok(DeclarationIndex {
        modules,
        calls,
        matches,
        inputs: DiscoveryInputs {
            snapshots,
            files: strings(files),
            missing: strings(missing),
            configs: strings(configs),
        },
    })
}

pub struct IndexTask(DiscoveryOptions);

impl Task for IndexTask {
    type Output = DeclarationIndex;
    type JsValue = DeclarationIndex;
    fn compute(&mut self) -> Result<Self::Output> {
        build(&self.0)
    }
    fn resolve(&mut self, _: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[napi]
pub fn index_declarations(options: DiscoveryOptions) -> AsyncTask<IndexTask> {
    AsyncTask::new(IndexTask(options))
}

#[napi]
impl DeclarationIndex {
    #[napi]
    pub fn inputs(&self) -> DiscoveryInputs {
        self.inputs.clone()
    }

    #[napi]
    pub fn find(&self, from: String, imported: String) -> Vec<CallSite> {
        self.matches
            .get(&(from, imported))
            .into_iter()
            .flatten()
            .map(|&id| {
                let (path, i) = &self.calls[id];
                let call = &self.modules[path].calls[*i];
                CallSite {
                    id: id as u32,
                    file: path_string(path),
                    line: call.line,
                    column: call.column,
                    argument_count: call.arguments.len() as u32,
                }
            })
            .collect()
    }

    #[napi]
    pub fn evaluate(&self, id: u32, argument: u32) -> Result<String> {
        let (file, i) = self
            .calls
            .get(id as usize)
            .ok_or_else(|| Error::from_reason("Unknown call"))?;
        let call = &self.modules[file].calls[*i];
        let error = |reason: String| {
            Error::from_reason(format!(
                "{}:{}:{}: Cannot evaluate argument {argument} of {} from {}: {reason}",
                file.display(),
                call.line,
                call.column,
                call.imported,
                call.from
            ))
        };
        let expr = call
            .arguments
            .get(argument as usize)
            .ok_or_else(|| error("argument is missing".into()))?;
        if call.arguments[..=argument as usize]
            .iter()
            .any(|e| matches!(e, parse::Expr::Spread(_)))
        {
            return Err(error("argument position depends on a spread".into()));
        }
        let value = eval::evaluate(&self.modules, file, expr).map_err(error)?;
        serde_json::to_string(&value).map_err(|e| error(e.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn analyze(source: &str) -> DeclarationIndex {
        let root = tempfile::tempdir().unwrap();
        let entry = root.path().join("entry.ts");
        std::fs::write(&entry, source).unwrap();
        build(&DiscoveryOptions {
            root: path_string(root.path()),
            pack_root: path_string(root.path()),
            entries: vec![path_string(&entry)],
            tsconfig: None,
            extensions: vec![".ts".into()],
            transformed: HashMap::new(),
        })
        .unwrap()
    }

    #[test]
    fn rejects_mutations_cycles_spreads_and_dynamic_calls_without_running_them() {
        let index = analyze(
            r#"
            import { register } from "api";
            const a = { b };
            const b = { a };
            const x = { option: 1 };
            const list = [1];
            x.option = 2;
            list.push(2);
            register(a, x, list, Date.now(), ...list);
        "#,
        );
        for (i, expected) in [
            "cyclic",
            "mutated",
            "mutated",
            "function calls",
            "spread",
            "missing",
        ]
        .iter()
        .enumerate()
        {
            let error = index.evaluate(0, i as u32).unwrap_err();
            assert!(error.reason.contains(expected), "{}", error.reason);
        }
    }

    #[test]
    fn matches_by_binding_and_uses_javascript_primitive_formatting() {
        let index = analyze(
            r#"import init from 'api';
function local(init: Function) { init(1); }
"😀"; init({ name: `${-0}:${1e-8}:${true}:${null}`, count: [null, 2].length });
"#,
        );
        let calls = index.find("api".into(), "default".into());
        assert_eq!(calls.len(), 1);
        assert_eq!((calls[0].line, calls[0].column), (3, 7));
        let result: serde_json::Value =
            serde_json::from_str(&index.evaluate(0, 0).unwrap()).unwrap();
        assert_eq!(result, json!({"name":"0:1e-8:true:null","count":2}));
    }
}
