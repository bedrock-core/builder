use crate::{identity, relative};
use napi::bindgen_prelude::{Error, Result};
use napi_derive::napi;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[napi(object)]
pub struct PluginSelection {
    pub name: String,
    pub packs: Vec<String>,
    pub before: Option<Vec<String>>,
    pub after: Option<Vec<String>>,
}

#[napi]
pub fn validate_plugins(profile: String, plugins: Vec<PluginSelection>) -> Result<()> {
    let mut positions = BTreeMap::new();
    for (index, plugin) in plugins.iter().enumerate() {
        for pack in &plugin.packs {
            positions
                .entry((pack, &plugin.name))
                .or_insert_with(Vec::new)
                .push(index);
        }
    }

    for (index, plugin) in plugins.iter().enumerate() {
        for pack in &plugin.packs {
            for (position, names) in [("before", &plugin.before), ("after", &plugin.after)] {
                for name in names.iter().flatten() {
                    let owner = &plugin.name;
                    let matches = positions
                        .get(&(pack, name))
                        .map(Vec::as_slice)
                        .unwrap_or_default();
                    let message = match matches {
                        [] => {
                            format!("Import {name} and place it {position} {owner} for this pack")
                        }
                        [other]
                            if (*other < index && position == "before")
                                || (*other > index && position == "after") =>
                        {
                            continue;
                        }
                        [other] if *other == index => format!("{owner} cannot require itself"),
                        [other] => format!(
                            "Move {name} (plugins[{other}]) {position} {owner} (plugins[{index}])"
                        ),
                        _ => format!(
                            "{owner} requires a single {name} plugin, found {} matching instances",
                            matches.len()
                        ),
                    };
                    return Err(Error::from_reason(format!(
                        "Profile {profile}, pack {pack}: {message}"
                    )));
                }
            }
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    id: String,
    #[serde(default)]
    kind: String,
    pack: Option<String>,
    rule_index: Option<usize>,
    order: Option<String>,
    #[serde(default)]
    import_prefixes: Vec<String>,
    #[serde(default)]
    after: Vec<String>,
    #[serde(default)]
    requires: Vec<String>,
    #[serde(default)]
    imports: Vec<String>,
    #[serde(default)]
    produces: Vec<String>,
    #[serde(default)]
    produces_prefixes: Vec<String>,
    #[serde(default)]
    exclusive: bool,
}

#[derive(Serialize)]
struct Dependency {
    job: String,
    artifacts: BTreeSet<String>,
}

#[derive(Serialize)]
struct Plan {
    dependencies: BTreeMap<String, Vec<Dependency>>,
    batches: Vec<Vec<String>>,
}

// A pack's file hooks are serial. Script jobs see the complete preparation
// phase, including cross-pack emissions, before any output is published.
fn link_phases(jobs: &mut [Job]) -> Result<()> {
    let mut prior = BTreeMap::new();
    let mut preparation = Vec::new();
    let mut all = Vec::new();
    for job in jobs {
        match job.kind.as_str() {
            "manifest" => {}
            "files" => {
                let pack = job
                    .pack
                    .as_ref()
                    .ok_or_else(|| Error::from_reason("File job needs pack"))?;
                job.after.push(
                    prior
                        .insert(pack.clone(), job.id.clone())
                        .unwrap_or_else(|| "manifest".into()),
                );
                preparation.push(job.id.clone());
            }
            "finalize" | "script" => {
                if preparation.is_empty() {
                    preparation.push("manifest".into());
                }
                job.after.clone_from(&preparation);
                if job.kind == "finalize" {
                    preparation = vec![job.id.clone()];
                }
            }
            "publish" => job.after = std::mem::take(&mut all),
            _ => {
                return Err(Error::from_reason(format!(
                    "Unexpected job kind: {}",
                    job.kind
                )));
            }
        }
        all.push(job.id.clone());
    }
    Ok(())
}

fn schedule(jobs: &[Job], width: usize) -> std::result::Result<Plan, String> {
    if width == 0 {
        return Err("Job concurrency must be positive".into());
    }
    let mut ids = BTreeMap::new();
    let mut exact = BTreeMap::new();
    let mut prefixes = Vec::new();
    for (index, job) in jobs.iter().enumerate() {
        if job.id.is_empty() || ids.insert(&job.id, index).is_some() {
            return Err(format!("Duplicate or empty job ID: {}", job.id));
        }
        for artifact in &job.produces {
            if artifact.is_empty() {
                return Err(format!("Job {} declares an empty artifact ID", job.id));
            }
            if let Some(first) = exact.insert(artifact, index)
                && first != index
            {
                return Err(format!(
                    "Artifact {artifact} has multiple producers: {} and {}",
                    jobs[first].id, job.id
                ));
            }
        }
        for prefix in &job.produces_prefixes {
            if prefix.is_empty() {
                return Err(format!("Job {} declares an empty artifact prefix", job.id));
            }
            prefixes.push((prefix, index));
        }
    }

    for (i, &(prefix, owner)) in prefixes.iter().enumerate() {
        let overlap = prefixes[..i]
            .iter()
            .filter(|(other, _)| {
                prefix.starts_with(other.as_str()) || other.starts_with(prefix.as_str())
            })
            .map(|(_, index)| *index)
            .chain(
                exact
                    .iter()
                    .filter_map(|(id, index)| id.starts_with(prefix.as_str()).then_some(*index)),
            )
            .find(|other| *other != owner);
        if let Some(other) = overlap {
            return Err(format!(
                "Artifact prefix {prefix} has overlapping producers: {} and {}",
                jobs[owner].id, jobs[other].id
            ));
        }
    }

    let mut dependencies = vec![BTreeMap::<usize, BTreeSet<String>>::new(); jobs.len()];
    for (index, job) in jobs.iter().enumerate() {
        let edges = &mut dependencies[index];
        for id in &job.after {
            let producer = ids
                .get(id)
                .ok_or_else(|| format!("Job {} depends on unknown job {id}", job.id))?;
            edges.entry(*producer).or_default();
        }
        let mut depend = |producer: usize, artifact: &str| -> std::result::Result<(), String> {
            // Compare rule positions across packs, independently of pack enumeration.
            if let (Some(from), Some(to)) = (jobs[producer].rule_index, job.rule_index)
                && from >= to
            {
                let source = &jobs[producer];
                if source.order != job.order {
                    return Err(format!(
                        "Artifact {artifact} is read too early. {} ({}) must run before {} ({}). Check buildPack hook priorities",
                        source.id,
                        source.order.as_deref().unwrap_or("normal"),
                        job.id,
                        job.order.as_deref().unwrap_or("normal")
                    ));
                }
                return Err(format!(
                    "Artifact {artifact} is read too early. Move {} before {} in the plugin order",
                    jobs[producer].id, job.id
                ));
            }
            edges
                .entry(producer)
                .or_default()
                .insert(artifact.to_owned());
            Ok(())
        };
        for (required, inputs) in [(true, &job.requires), (false, &job.imports)] {
            for artifact in inputs {
                let mut found = false;
                for producer in
                    exact
                        .get(artifact)
                        .copied()
                        .into_iter()
                        .chain(prefixes.iter().filter_map(|(prefix, producer)| {
                            artifact.starts_with(prefix.as_str()).then_some(*producer)
                        }))
                {
                    if required || producer != index {
                        depend(producer, artifact)?;
                        found = true;
                    }
                }
                if required && !found {
                    return Err(format!(
                        "Job {} requires artifact {artifact} with no producer",
                        job.id
                    ));
                }
            }
        }
        for prefix in &job.import_prefixes {
            if prefix.is_empty() {
                return Err(format!("Job {} imports an empty artifact prefix", job.id));
            }
            for (id, producer) in &exact {
                if id.starts_with(prefix) {
                    depend(*producer, id)?;
                }
            }
            for (namespace, producer) in &prefixes {
                if namespace.starts_with(prefix) || prefix.starts_with(namespace.as_str()) {
                    depend(*producer, &format!("{}*", namespace))?;
                }
            }
        }
    }

    let mut remaining = dependencies.iter().map(BTreeMap::len).collect::<Vec<_>>();
    let mut followers = vec![Vec::new(); jobs.len()];
    for (index, edges) in dependencies.iter().enumerate() {
        for producer in edges.keys() {
            followers[*producer].push(index);
        }
    }

    let mut ready = remaining
        .iter()
        .enumerate()
        .filter_map(|(job, count)| (*count == 0).then_some(job))
        .collect::<BTreeSet<_>>();
    let mut batches = Vec::new();
    let mut scheduled = 0;
    while let Some(&first) = ready.first() {
        let batch = if jobs[first].exclusive {
            vec![first]
        } else {
            ready
                .iter()
                .copied()
                .take_while(|index| !jobs[*index].exclusive)
                .take(width)
                .collect::<Vec<_>>()
        };
        for job in &batch {
            ready.remove(job);
        }
        for job in &batch {
            for &follower in &followers[*job] {
                remaining[follower] -= 1;
                if remaining[follower] == 0 {
                    ready.insert(follower);
                }
            }
        }
        scheduled += batch.len();
        batches.push(
            batch
                .into_iter()
                .map(|index| jobs[index].id.clone())
                .collect(),
        );
    }

    if scheduled != jobs.len() {
        let cycle = find_cycle(jobs, &dependencies, &remaining);
        return Err(format!("Job dependency cycle: {}", cycle.join(" -> ")));
    }

    let dependencies = jobs
        .iter()
        .zip(dependencies)
        .map(|(job, edges)| {
            (
                job.id.clone(),
                edges
                    .into_iter()
                    .map(|(index, artifacts)| Dependency {
                        job: jobs[index].id.clone(),
                        artifacts,
                    })
                    .collect(),
            )
        })
        .collect();
    Ok(Plan {
        dependencies,
        batches,
    })
}

fn find_cycle(
    jobs: &[Job],
    dependencies: &[BTreeMap<usize, BTreeSet<String>>],
    pending: &[usize],
) -> Vec<String> {
    let mut positions = BTreeMap::new();
    let mut chain = Vec::new();
    let mut index = pending.iter().position(|count| *count > 0).unwrap();
    loop {
        if let Some(position) = positions.insert(index, chain.len()) {
            chain.push(jobs[index].id.clone());
            return chain.split_off(position);
        }
        chain.push(jobs[index].id.clone());
        index = *dependencies[index]
            .keys()
            .find(|job| pending[**job] > 0)
            .unwrap();
    }
}

#[napi(object)]
pub struct ArtifactClaim {
    pub kind: String,
    pub key: String,
    pub replace: bool,
    pub destination: Option<String>,
}

#[derive(PartialEq)]
struct Owner {
    job: String,
    destination: Option<String>,
}

#[napi]
pub struct ArtifactLedger {
    jobs: BTreeMap<String, Job>,
    artifacts: BTreeMap<String, Option<usize>>,
    claims: BTreeMap<(String, String), Owner>,
}

#[napi]
impl ArtifactLedger {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            jobs: BTreeMap::new(),
            artifacts: BTreeMap::new(),
            claims: BTreeMap::new(),
        }
    }

    #[napi]
    pub fn plan(&mut self, jobs: String, concurrency: u32) -> Result<String> {
        let decode = |e: serde_json::Error| Error::from_reason(e.to_string());
        let mut jobs: Vec<Job> = serde_json::from_str(&jobs).map_err(decode)?;
        link_phases(&mut jobs)?;
        let plan = schedule(&jobs, concurrency as usize).map_err(Error::from_reason)?;
        self.jobs = jobs.into_iter().map(|job| (job.id.clone(), job)).collect();
        serde_json::to_string(&plan).map_err(decode)
    }

    #[napi]
    pub fn imports(&self, id: String) -> Result<Vec<String>> {
        let job = self.job(&id)?;
        let mut ids = BTreeSet::new();
        for name in job.imports.iter().chain(&job.requires) {
            if let Some((key, rank)) = self.artifacts.get_key_value(name) {
                ids.insert((rank, key));
            }
        }
        for prefix in &job.import_prefixes {
            for (key, rank) in self.artifacts.range(prefix.clone()..) {
                if !key.starts_with(prefix) {
                    break;
                }
                ids.insert((rank, key));
            }
        }
        // JavaScript compares strings by UTF-16 code unit, including non-BMP IDs.
        let mut ids: Vec<_> = ids.into_iter().collect();
        ids.sort_by(|(a, x), (b, y)| {
            a.cmp(b)
                .then_with(|| x.encode_utf16().cmp(y.encode_utf16()))
        });
        Ok(ids.into_iter().map(|(_, key)| key.clone()).collect())
    }

    #[napi]
    pub fn reserve(
        &mut self,
        job: String,
        claims: Vec<ArtifactClaim>,
        expose_imports: bool,
    ) -> Result<()> {
        let mut next = BTreeMap::<(String, String), Owner>::new();
        for claim in claims {
            let kind = claim.kind.as_str();
            if kind == "artifact"
                && let Some(spec) = self.jobs.get(&job)
                && spec.rule_index.is_some()
                && !spec.produces.contains(&claim.key)
                && !spec
                    .produces_prefixes
                    .iter()
                    .any(|prefix| claim.key.starts_with(prefix))
            {
                return Err(Error::from_reason(format!(
                    "{job} emitted undeclared artifact {}",
                    claim.key
                )));
            }
            let key = match kind {
                "file" => identity(relative(&claim.key).map_err(Error::from_reason)?),
                "artifact" | "module" if !claim.key.is_empty() => claim.key.clone(),
                _ => {
                    return Err(Error::from_reason(format!(
                        "Job {job} emitted an invalid {kind} claim: {}",
                        claim.key
                    )));
                }
            };
            let key = (claim.kind, key);
            let owner = Owner {
                job: job.clone(),
                destination: claim.destination.as_deref().map(identity),
            };
            if let Some(previous) = next.get(&key).or_else(|| self.claims.get(&key))
                && !(claim.replace && previous == &owner)
            {
                return Err(Error::from_reason(format!(
                    "Job {job} conflicts with {} for {} {}",
                    previous.job, key.0, claim.key
                )));
            }
            next.insert(key, owner);
        }
        for (kind, key) in next.keys() {
            if kind == "artifact" && expose_imports {
                self.artifacts.insert(
                    key.clone(),
                    self.jobs.get(&job).and_then(|spec| spec.rule_index),
                );
            }
        }
        self.claims.extend(next);
        Ok(())
    }

    fn job(&self, id: &str) -> Result<&Job> {
        self.jobs
            .get(id)
            .ok_or_else(|| Error::from_reason(format!("Unknown job: {id}")))
    }

    fn require(&self, job: &str, id: &str) -> Result<()> {
        if !self.artifacts.contains_key(id) {
            return Err(Error::from_reason(format!(
                "Job {job} requires artifact {id}, but its producers emitted no matching artifact"
            )));
        }
        Ok(())
    }

    #[napi]
    pub fn check_read(&self, job: String, id: String, optional: bool) -> Result<()> {
        let spec = self.job(&job)?;
        if !spec.requires.contains(&id)
            && !spec.imports.contains(&id)
            && !spec
                .import_prefixes
                .iter()
                .any(|prefix| id.starts_with(prefix))
        {
            return Err(Error::from_reason(format!(
                "{job} reads undeclared artifact {id}"
            )));
        }
        if !optional {
            self.require(&job, &id)?;
        }
        Ok(())
    }

    #[napi]
    pub fn check_inputs(&self, job: String) -> Result<()> {
        for id in &self.job(&job)?.requires {
            self.require(&job, id)?;
        }
        Ok(())
    }

    #[napi]
    pub fn verify(&self, job: String) -> Result<()> {
        for id in &self.job(&job)?.produces {
            if self
                .claims
                .get(&("artifact".into(), id.clone()))
                .map(|owner| owner.job.as_str())
                != Some(job.as_str())
            {
                return Err(Error::from_reason(format!(
                    "Job {job} did not produce declared artifact {id}"
                )));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn jobs(value: serde_json::Value) -> Vec<Job> {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn validates_requirements_in_profile_order_per_pack() {
        let selection = |name: &str, pack: &str| PluginSelection {
            name: name.into(),
            packs: vec![pack.into()],
            before: None,
            after: None,
        };
        let guides = || PluginSelection {
            after: Some(vec!["ui".into()]),
            ..selection("guides", "forest")
        };
        let ui = || selection("ui", "forest");
        let validate = |plugins| validate_plugins("default".into(), plugins);
        validate(vec![selection("ui", "river"), guides(), ui()]).unwrap();
        assert!(
            validate(vec![guides(), selection("ui", "river")])
                .unwrap_err()
                .reason
                .contains("pack forest")
        );
        assert!(
            validate(vec![ui(), guides()])
                .unwrap_err()
                .reason
                .contains("Move ui")
        );
    }

    #[test]
    fn checks_artifact_order_by_rule_position_across_packs() {
        let plan = |position| {
            schedule(
                &jobs(json!([
                    {"id":"consumer","ruleIndex":1,"importPrefixes":["screens:"]},
                    {"id":"producer","ruleIndex":position,"producesPrefixes":["screens:guides:"]}
                ])),
                2,
            )
        };
        assert_eq!(plan(0).unwrap().dependencies["consumer"][0].job, "producer");
        assert!(
            plan(2)
                .err()
                .unwrap()
                .contains("Move producer before consumer")
        );
        assert!(
            schedule(
                &jobs(json!([
                    {"id":"a","producesPrefixes":["screens:"]},
                    {"id":"b","produces":["screens:home"]}
                ])),
                1
            )
            .err()
            .unwrap()
            .contains("overlapping producers")
        );
    }

    #[test]
    fn schedules_ready_jobs_and_resolves_artifact_prefixes() {
        let plan = schedule(
            &jobs(json!([
                {"id": "bundle", "imports": ["generator:pack:settings.json"]},
                {"id": "generate", "requires": ["input"], "producesPrefixes": ["generator:pack:"]},
                {"id": "input", "produces": ["input"]},
                {"id": "independent"},
                {"id": "publish", "exclusive": true, "after": ["bundle", "independent"]}
            ])),
            2,
        )
        .unwrap();
        assert_eq!(
            plan.batches,
            [
                vec!["input", "independent"],
                vec!["generate"],
                vec!["bundle"],
                vec!["publish"],
            ]
        );
        assert_eq!(plan.dependencies["bundle"][0].job, "generate");
        assert!(
            plan.dependencies["bundle"][0]
                .artifacts
                .contains("generator:pack:settings.json")
        );
    }

    #[test]
    fn finds_missing_producers_and_reports_the_actual_cycle() {
        assert!(
            schedule(&jobs(json!([{"id":"read","requires":["missing"]}])), 2)
                .err()
                .unwrap()
                .contains("requires artifact missing with no producer")
        );

        let error = schedule(
            &jobs(json!([
                {"id": "publish", "after": ["a"]},
                {"id": "a", "after": ["b"]},
                {"id": "b", "after": ["a"]}
            ])),
            3,
        )
        .err()
        .unwrap();
        assert!(error.contains("a -> b -> a"));
        assert!(!error.contains("publish"));
    }

    #[test]
    fn rejects_duplicate_producers_and_preserves_owned_replacements() {
        assert!(
            schedule(
                &jobs(json!([
                    {"id": "a", "produces": ["x"]}, {"id": "b", "produces": ["x"]}
                ])),
                2
            )
            .err()
            .unwrap()
            .contains("multiple producers")
        );
        let mut ledger = ArtifactLedger::new();
        let file = |replace| {
            vec![ArtifactClaim {
                kind: "file".into(),
                key: "pack/value.json".into(),
                replace,
                destination: None,
            }]
        };
        ledger.reserve("a".into(), file(false), true).unwrap();
        ledger.reserve("a".into(), file(true), true).unwrap();
        assert!(ledger.reserve("b".into(), file(true), true).is_err());
        let artifact = |path: &str| {
            vec![ArtifactClaim {
                kind: "artifact".into(),
                key: "shared".into(),
                replace: true,
                destination: Some(path.into()),
            }]
        };
        ledger
            .reserve("a".into(), artifact("pack/first.json"), true)
            .unwrap();
        assert!(
            ledger
                .reserve("a".into(), artifact("pack/second.json"), true)
                .is_err()
        );
        ledger.require("reader", "shared").unwrap();
        assert!(ledger.require("reader", "unemitted").is_err());
        assert!(ledger.plan("[]".into(), 1).is_ok());
    }

    #[test]
    fn only_exposes_importable_artifacts_and_checks_reads_against_the_job() {
        let mut ledger = ArtifactLedger::new();
        let data = json!([
            { "id": "manifest", "kind": "manifest" },
            { "id": "record", "pack": "a", "kind": "files", "ruleIndex": 0, "producesPrefixes": ["schema:"] },
            { "id": "read", "pack": "a", "kind": "files", "ruleIndex": 1, "importPrefixes": ["schema:"] }
        ]);
        ledger.plan(data.to_string(), 1).unwrap();
        let claim = |key: &str| {
            vec![ArtifactClaim {
                kind: "artifact".into(),
                key: key.into(),
                replace: false,
                destination: None,
            }]
        };
        ledger
            .reserve("module".into(), claim("schema:private"), false)
            .unwrap();
        assert!(
            ledger
                .reserve("record".into(), claim("unexpected"), true)
                .is_err()
        );
        ledger
            .reserve("record".into(), claim("schema:one"), true)
            .unwrap();
        assert_eq!(ledger.imports("read".into()).unwrap(), ["schema:one"]);
        assert!(
            ledger
                .check_read("read".into(), "unrelated".into(), true)
                .is_err()
        );
        assert!(
            ledger
                .check_read("read".into(), "schema:private".into(), false)
                .is_err()
        );
        ledger
            .check_read("read".into(), "schema:optional".into(), true)
            .unwrap();
        ledger
            .check_read("read".into(), "schema:one".into(), false)
            .unwrap();
    }
}
