use serde::de::{DeserializeSeed, Deserializer, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Number, Value};
use std::borrow::Cow;
use std::fmt;
use std::path::Path;

pub const EXTENSIONS: [&str; 3] = ["json", "jsonc", "json5"];

pub fn is_json(path: &Path) -> bool {
    path.extension()
        .and_then(|name| name.to_str())
        .is_some_and(|ext| EXTENSIONS.iter().any(|name| ext.eq_ignore_ascii_case(name)))
}

pub fn parse(bytes: &[u8]) -> std::result::Result<Value, String> {
    let source = text(bytes)?;
    match serde_json::from_str(source) {
        Ok(value) => Ok(value),
        Err(_) => relaxed(source),
    }
}

pub fn normalize(bytes: &[u8]) -> std::result::Result<Cow<'_, str>, String> {
    let source = text(bytes)?;
    if serde_json::from_str::<&serde_json::value::RawValue>(source).is_ok() {
        return Ok(Cow::Borrowed(source));
    }
    let value = relaxed(source)?;
    serde_json::to_string(&value)
        .map(Cow::Owned)
        .map_err(|error| error.to_string())
}

fn text(bytes: &[u8]) -> std::result::Result<&str, String> {
    std::str::from_utf8(bytes)
        .map(|source| source.strip_prefix('\u{feff}').unwrap_or(source))
        .map_err(|error| error.to_string())
}

fn relaxed(source: &str) -> std::result::Result<Value, String> {
    json5::from_str::<Parsed>(source)
        .map(|parsed| parsed.0)
        .map_err(|error| error.to_string())
}

struct Parsed(Value);

impl<'de> serde::Deserialize<'de> for Parsed {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        FiniteValue(0).deserialize(deserializer).map(Self)
    }
}

struct FiniteValue(u16);

impl<'de> DeserializeSeed<'de> for FiniteValue {
    type Value = Value;

    fn deserialize<D: Deserializer<'de>>(
        self,
        deserializer: D,
    ) -> std::result::Result<Value, D::Error> {
        if self.0 >= 128 {
            return Err(serde::de::Error::custom("JSON nesting exceeds 127 levels"));
        }
        deserializer.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for FiniteValue {
    type Value = Value;

    fn expecting(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str("a JSON value")
    }

    fn visit_bool<E: serde::de::Error>(self, value: bool) -> std::result::Result<Value, E> {
        Ok(value.into())
    }

    fn visit_i64<E: serde::de::Error>(self, value: i64) -> std::result::Result<Value, E> {
        Ok(value.into())
    }

    fn visit_u64<E: serde::de::Error>(self, value: u64) -> std::result::Result<Value, E> {
        Ok(value.into())
    }

    fn visit_f64<E: serde::de::Error>(self, value: f64) -> std::result::Result<Value, E> {
        Number::from_f64(value)
            .map(Value::Number)
            .ok_or_else(|| E::custom("JSON numbers must be finite"))
    }

    fn visit_str<E: serde::de::Error>(self, value: &str) -> std::result::Result<Value, E> {
        Ok(value.into())
    }

    fn visit_unit<E: serde::de::Error>(self) -> std::result::Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut values: A) -> std::result::Result<Value, A::Error> {
        let mut array = Vec::new();
        while let Some(value) = values.next_element_seed(FiniteValue(self.0 + 1))? {
            array.push(value);
        }
        Ok(Value::Array(array))
    }

    fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> std::result::Result<Value, A::Error> {
        let mut object = Map::new();
        while let Some(key) = entries.next_key::<String>()? {
            object.insert(key, entries.next_value_seed(FiniteValue(self.0 + 1))?);
        }
        Ok(Value::Object(object))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_relaxed_json_with_strict_output() {
        let source = br#"{ /* comment */ message: 'hi', amount: 0x10, values: [true, null,], }"#;
        let output = normalize(source).unwrap();
        assert_eq!(
            output,
            r#"{"message":"hi","amount":16,"values":[true,null]}"#
        );
        assert!(normalize(br#"{value: [Infinity]}"#).is_err());
        assert!(normalize(br#"{value: 1} {value: 2}"#).is_err());
        assert_eq!(normalize(b" { \"a\": 1 }\n").unwrap(), " { \"a\": 1 }\n");
    }
}
