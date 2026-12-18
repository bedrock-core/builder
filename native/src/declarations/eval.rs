use super::parse::{Expr, Module};
use serde_json::{Map, Value};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

pub(super) fn evaluate(
    modules: &BTreeMap<PathBuf, Module>,
    path: &Path,
    expr: &Expr,
) -> Result<Value, String> {
    let mut state = State {
        remaining: 100_000,
        visiting: Vec::new(),
    };
    visit(modules, path, expr, 0, &mut state)
}

struct State<'a> {
    remaining: usize,
    visiting: Vec<&'a Expr>,
}

fn visit<'a>(
    modules: &'a BTreeMap<PathBuf, Module>,
    path: &Path,
    expr: &Expr,
    depth: usize,
    state: &mut State<'a>,
) -> Result<Value, String> {
    if depth > 64 || state.remaining == 0 {
        return Err(format!(
            "{}: cyclic or excessively complex expression",
            path.display()
        ));
    }
    state.remaining -= 1;
    let module = &modules[path];
    let fail = |reason: &str| format!("{}: {reason}", path.display());
    let follow = |file: &Path, value: &'a Expr, state: &mut State<'a>| {
        if state
            .visiting
            .iter()
            .any(|entry| std::ptr::eq(*entry, value))
        {
            return Err(fail("cyclic constant"));
        }
        state.visiting.push(value);
        let result = visit(modules, file, value, depth + 1, state);
        state.visiting.pop();
        result
    };
    let mut read = |expr: &Expr| visit(modules, path, expr, depth + 1, state);
    match expr {
        Expr::Value(value) => Ok(value.clone()),
        Expr::Dynamic(reason) => Err(format!("{}:{reason}", path.display())),
        Expr::Ref(id) => follow(
            path,
            module
                .bindings
                .get(id)
                .ok_or_else(|| fail("expected a constant binding"))?,
            state,
        ),
        Expr::Import(source, name) => {
            let target = module
                .links
                .get(source)
                .ok_or_else(|| fail(&format!("cannot statically read {source}")))?;
            let value = modules[target]
                .exports
                .get(name)
                .ok_or_else(|| fail(&format!("missing static export {name} in {source}")))?;
            follow(target, value, state)
        }
        Expr::Object(items) => {
            let mut obj = Map::new();
            for (key, value) in items {
                let value = read(value)?;
                if let Some(key) = key {
                    obj.insert(key.clone(), value);
                } else if let Value::Object(props) = value {
                    obj.extend(props);
                } else {
                    return Err(fail("object spread requires a static object"));
                }
            }
            Ok(Value::Object(obj))
        }
        Expr::Array(items) => {
            let mut arr = Vec::new();
            for item in items {
                if let Expr::Spread(inner) = item {
                    let Value::Array(values) = read(inner)? else {
                        return Err(fail("array spread requires a static array"));
                    };
                    arr.extend(values);
                } else {
                    arr.push(read(item)?);
                }
            }
            Ok(Value::Array(arr))
        }
        Expr::Spread(_) => Err(fail("unexpected spread")),
        Expr::Property(base, key) => {
            if let Expr::Ref(id) = base.as_ref()
                && let Some(Expr::Import(from, name)) = module.bindings.get(id)
                && name == "*"
            {
                return read(&Expr::Import(from.clone(), key.clone()));
            }
            let mut value = read(base)?;
            let result = match &mut value {
                Value::Array(items) if key == "length" => Some(Value::from(items.len())),
                Value::Array(items) => key
                    .parse::<usize>()
                    .ok()
                    .filter(|n| n.to_string() == *key)
                    .and_then(|i| items.get_mut(i).map(Value::take)),
                Value::Object(map) => map.remove(key),
                _ => None,
            };
            result.ok_or_else(|| fail(&format!("unknown property {key}")))
        }
        Expr::Negate(inner) => {
            let number = read(inner)?
                .as_f64()
                .ok_or_else(|| fail("expected a number"))?;
            Ok(Value::from(-number))
        }
        Expr::Template(parts) => {
            let mut out = String::new();
            for part in parts {
                match read(part)? {
                    Value::String(s) => out.push_str(&s),
                    Value::Bool(v) => out.push_str(if v { "true" } else { "false" }),
                    Value::Null => out.push_str("null"),
                    Value::Number(v) => {
                        out.push_str(dragonbox_ecma::Buffer::new().format(v.as_f64().unwrap()))
                    }
                    _ => return Err(fail("expected a primitive template substitution")),
                }
            }
            Ok(Value::String(out))
        }
    }
}
