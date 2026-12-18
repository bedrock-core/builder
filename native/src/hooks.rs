use crate::compile_globs;
use globset::GlobSet;
use napi::bindgen_prelude::{Error, Result};
use napi_derive::napi;
use regex_automata::meta::Regex;
use std::collections::{HashMap, HashSet};

#[napi(object)]
pub struct HookPack {
    pub id: String,
    pub kind: String,
    pub paths: Vec<String>,
    pub prefix: String,
    pub entries: Vec<u32>,
    pub manifests: Vec<u32>,
}

#[napi(object)]
pub struct Patterns {
    pub globs: Vec<String>,
    pub regex: Vec<String>,
    pub extra: Option<Vec<String>>,
}

struct Matcher {
    globs: GlobSet,
    regex: Option<Regex>,
    extra: Option<HashSet<String>>,
}

impl Matcher {
    fn new(patterns: Patterns) -> Result<Self> {
        let regex = if patterns.regex.is_empty() {
            None
        } else {
            Some(
                Regex::new_many(&patterns.regex)
                    .map_err(|error| Error::from_reason(error.to_string()))?,
            )
        };
        Ok(Self {
            globs: compile_globs(patterns.globs)?,
            regex,
            extra: patterns.extra.map(|paths| paths.into_iter().collect()),
        })
    }

    fn matches(&self, path: &str) -> bool {
        self.extra
            .as_ref()
            .is_some_and(|paths| paths.contains(path))
            || self.globs.is_match(path)
            || self.regex.as_ref().is_some_and(|re| re.is_match(path))
    }
}

struct Inventory {
    kind: String,
    paths: Vec<String>,
    prefix: String,
    entries: HashSet<u32>,
    manifests: HashSet<u32>,
}

#[napi]
pub struct HookRegistry {
    packs: HashMap<String, Inventory>,
}

#[napi(object)]
pub struct HookMatch {
    pub pack: String,
    pub files: Vec<u32>,
}

#[napi(object)]
pub struct HookFilter {
    pub kind: Option<String>,
    pub include: Option<Patterns>,
    pub exclude: Option<Patterns>,
    pub project_relative: bool,
    pub read_manifests: bool,
    pub pack_only: bool,
}

#[napi]
impl HookRegistry {
    #[napi(constructor)]
    pub fn new(packs: Vec<HookPack>) -> Self {
        Self {
            packs: packs
                .into_iter()
                .map(|p| {
                    (
                        p.id,
                        Inventory {
                            kind: p.kind,
                            paths: p.paths,
                            prefix: p.prefix,
                            entries: p.entries.into_iter().collect(),
                            manifests: p.manifests.into_iter().collect(),
                        },
                    )
                })
                .collect(),
        }
    }

    // One compiled matcher per hook, shared by every candidate pack.
    #[napi]
    pub fn select(&self, owners: Vec<String>, filter: HookFilter) -> Result<Vec<HookMatch>> {
        let include = filter.include.map(Matcher::new).transpose()?;
        let exclude = filter.exclude.map(Matcher::new).transpose()?;
        let mut results = Vec::new();
        for id in owners {
            let pack = self
                .packs
                .get(&id)
                .ok_or_else(|| Error::from_reason(format!("Unknown pack: {id}")))?;
            if filter.kind.as_ref().is_some_and(|kind| kind != &pack.kind) {
                continue;
            }
            let mut files = Vec::new();
            if !filter.pack_only || include.is_some() || exclude.is_some() {
                for (i, path) in pack.paths.iter().enumerate() {
                    let i = i as u32;
                    if !filter.pack_only
                        && (pack.entries.contains(&i)
                            || (!filter.read_manifests && pack.manifests.contains(&i)))
                    {
                        continue;
                    }
                    let project_path;
                    let path = if filter.project_relative {
                        project_path = format!("{}{}", pack.prefix, path);
                        &project_path
                    } else {
                        path
                    };
                    if include.as_ref().is_none_or(|m| m.matches(path))
                        && !exclude.as_ref().is_some_and(|m| m.matches(path))
                    {
                        files.push(i);
                        if filter.pack_only {
                            break;
                        }
                    }
                }
                if files.is_empty() && filter.pack_only {
                    continue;
                }
            }
            results.push(HookMatch { pack: id, files });
        }
        Ok(results)
    }
}

#[napi]
pub fn hook_order(orders: Vec<Option<String>>) -> Result<Vec<u32>> {
    let mut groups = [Vec::new(), Vec::new(), Vec::new()];
    for (index, order) in orders.iter().enumerate() {
        let group = match order.as_deref() {
            Some("pre") => 0,
            None => 1,
            Some("post") => 2,
            Some(other) => return Err(Error::from_reason(format!("Invalid hook order: {other}"))),
        };
        groups[group].push(index as u32);
    }
    Ok(groups.into_iter().flatten().collect())
}

#[test]
fn prioritizes_hooks_without_reordering_peers() {
    let orders = vec![
        None,
        Some("post".into()),
        Some("pre".into()),
        None,
        Some("pre".into()),
    ];
    assert_eq!(hook_order(orders).unwrap(), [2, 4, 0, 3, 1]);
    assert!(hook_order(vec![Some("middle".into())]).is_err());
}
