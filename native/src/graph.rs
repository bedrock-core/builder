use crate::{identity, relative};
use napi::bindgen_prelude::{Error, Result};
use napi_derive::napi;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    id: String,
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

#[napi]
pub fn plan_jobs(jobs: String, concurrency: u32) -> Result<String> {
    let jobs: Vec<Job> =
        serde_json::from_str(&jobs).map_err(|error| Error::from_reason(error.to_string()))?;
    let plan = schedule(&jobs, concurrency as usize).map_err(Error::from_reason)?;
    serde_json::to_string(&plan).map_err(|error| Error::from_reason(error.to_string()))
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

    let mut dependencies = vec![BTreeMap::<usize, BTreeSet<String>>::new(); jobs.len()];
    for (index, job) in jobs.iter().enumerate() {
        let edges = &mut dependencies[index];
        for id in &job.after {
            let producer = ids
                .get(id)
                .ok_or_else(|| format!("Job {} depends on unknown job {id}", job.id))?;
            edges.entry(*producer).or_default();
        }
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
                        edges.entry(producer).or_default().insert(artifact.clone());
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
    claims: BTreeMap<(String, String), Owner>,
}

#[napi]
impl ArtifactLedger {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            claims: BTreeMap::new(),
        }
    }

    #[napi]
    pub fn reserve(&mut self, job: String, claims: Vec<ArtifactClaim>) -> Result<()> {
        let mut next = BTreeMap::<(String, String), Owner>::new();
        for claim in claims {
            let kind = claim.kind.as_str();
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
        self.claims.extend(next);
        Ok(())
    }

    #[napi]
    pub fn require(&self, job: String, artifacts: Vec<String>) -> Result<()> {
        for id in artifacts {
            if !self.claims.contains_key(&("artifact".into(), id.clone())) {
                return Err(Error::from_reason(format!(
                    "Job {job} requires artifact {id}, but its producers emitted no matching artifact"
                )));
            }
        }
        Ok(())
    }

    #[napi]
    pub fn verify(&self, job: String, artifacts: Vec<String>) -> Result<()> {
        for id in artifacts {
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
        ledger.reserve("a".into(), file(false)).unwrap();
        ledger.reserve("a".into(), file(true)).unwrap();
        assert!(ledger.reserve("b".into(), file(true)).is_err());
        let artifact = |path: &str| {
            vec![ArtifactClaim {
                kind: "artifact".into(),
                key: "shared".into(),
                replace: true,
                destination: Some(path.into()),
            }]
        };
        ledger
            .reserve("a".into(), artifact("pack/first.json"))
            .unwrap();
        assert!(
            ledger
                .reserve("a".into(), artifact("pack/second.json"))
                .is_err()
        );
        ledger
            .require("reader".into(), vec!["shared".into()])
            .unwrap();
        assert!(
            ledger
                .require("reader".into(), vec!["unemitted".into()])
                .is_err()
        );
        assert!(plan_jobs("[]".into(), 1).is_ok());
    }
}
