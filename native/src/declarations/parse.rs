use oxc_allocator::Allocator;
use oxc_ast::{AstKind, ast::*};
use oxc_parser::Parser;
use oxc_semantic::{Scoping, SemanticBuilder, SymbolId};
use oxc_span::{GetSpan, SourceType};
use serde_json::Value;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

#[derive(Default)]
pub(super) struct Module {
    pub sources: Vec<String>,
    pub links: HashMap<String, PathBuf>,
    pub bindings: HashMap<SymbolId, Expr>,
    pub exports: HashMap<String, Expr>,
    pub calls: Vec<Call>,
}

pub(super) struct Call {
    pub from: String,
    pub imported: String,
    pub line: u32,
    pub column: u32,
    pub arguments: Vec<Expr>,
}

// Own only the data needed after Oxc's per-file arena is released. References
// remain symbolic so discovery never has to resolve an argument's value.
pub(super) enum Expr {
    Value(Value),
    Ref(SymbolId),
    Import(String, String),
    Object(Vec<(Option<String>, Expr)>),
    Array(Vec<Expr>),
    Spread(Box<Expr>),
    Property(Box<Expr>, String),
    Template(Vec<Expr>),
    Negate(Box<Expr>),
    Dynamic(String),
}

struct Reader<'a> {
    scope: &'a Scoping,
    source: &'a str,
    lines: Vec<usize>,
}

impl Reader<'_> {
    fn position(&self, start: u32) -> (u32, u32) {
        let start = start as usize;
        let line = self.lines.partition_point(|offset| *offset <= start);
        let column = self.source[self.lines[line - 1]..start]
            .encode_utf16()
            .count();
        (line as u32, column as u32 + 1)
    }

    fn dynamic(&self, offset: u32, reason: &str) -> Expr {
        let (line, column) = self.position(offset);
        Expr::Dynamic(format!("{line}:{column}: {reason}"))
    }

    fn symbol(&self, id: &IdentifierReference) -> Option<SymbolId> {
        self.scope.get_reference(id.reference_id.get()?).symbol_id()
    }

    fn expr(&self, node: &Expression, depth: usize) -> Expr {
        let next = |node: &Expression| self.expr(node, depth + 1);
        let fail = |reason| self.dynamic(node.span().start, reason);
        if depth > 96 {
            return fail("expression nesting limit exceeded");
        }
        match node.get_inner_expression() {
            Expression::BooleanLiteral(v) => Expr::Value(v.value.into()),
            Expression::NullLiteral(_) => Expr::Value(Value::Null),
            Expression::NumericLiteral(v) if v.value.is_finite() => Expr::Value(v.value.into()),
            Expression::StringLiteral(v) => Expr::Value(v.value.as_str().into()),
            Expression::Identifier(id) => self
                .symbol(id)
                .map(Expr::Ref)
                .unwrap_or_else(|| fail("unresolved identifier")),
            Expression::ObjectExpression(obj) => {
                let mut properties = Vec::new();
                for item in &obj.properties {
                    match item {
                        ObjectPropertyKind::ObjectProperty(p)
                            if p.kind == PropertyKind::Init && !p.method =>
                        {
                            if p.computed {
                                return fail("computed object key");
                            }
                            let Some(key) = p.key.static_name() else {
                                return fail("unsupported property key");
                            };
                            if key == "__proto__" && !p.shorthand {
                                return fail("object prototype");
                            }
                            properties.push((Some(key.into_owned()), next(&p.value)));
                        }
                        ObjectPropertyKind::SpreadProperty(p) => {
                            properties.push((None, next(&p.argument)))
                        }
                        _ => return fail("method or accessor"),
                    }
                }
                Expr::Object(properties)
            }
            Expression::ArrayExpression(array) => Expr::Array(
                array
                    .elements
                    .iter()
                    .map(|item| match item {
                        ArrayExpressionElement::SpreadElement(s) => {
                            Expr::Spread(Box::new(next(&s.argument)))
                        }
                        _ => item
                            .as_expression()
                            .map(next)
                            .unwrap_or_else(|| fail("sparse array")),
                    })
                    .collect(),
            ),
            Expression::StaticMemberExpression(m) if !m.optional => {
                Expr::Property(Box::new(next(&m.object)), m.property.name.to_string())
            }
            Expression::ComputedMemberExpression(m) if !m.optional => {
                let key = match m.expression.get_inner_expression() {
                    Expression::StringLiteral(v) => v.value.to_string(),
                    Expression::NumericLiteral(v) => {
                        dragonbox_ecma::Buffer::new().format(v.value).to_owned()
                    }
                    _ => return fail("dynamic property access"),
                };
                Expr::Property(Box::new(next(&m.object)), key)
            }
            Expression::TemplateLiteral(template) => {
                let mut parts = Vec::new();
                for (i, quasi) in template.quasis.iter().enumerate() {
                    let Some(text) = quasi.value.cooked else {
                        return fail("invalid template literal");
                    };
                    parts.push(Expr::Value(text.as_str().into()));
                    if let Some(value) = template.expressions.get(i) {
                        parts.push(next(value));
                    }
                }
                Expr::Template(parts)
            }
            Expression::UnaryExpression(e) if e.operator == UnaryOperator::UnaryNegation => {
                Expr::Negate(Box::new(next(&e.argument)))
            }
            Expression::CallExpression(_) => fail("function calls cannot be evaluated statically"),
            _ => fail("expression is not static JSON data"),
        }
    }

    fn call(&self, callee: &Expression, module: &Module) -> Option<(String, String)> {
        let (id, member) = match callee.get_inner_expression() {
            Expression::Identifier(id) => (id, None),
            Expression::StaticMemberExpression(m) => {
                let Expression::Identifier(id) = m.object.get_inner_expression() else {
                    return None;
                };
                (id, Some(m.property.name.to_string()))
            }
            _ => return None,
        };
        let Expr::Import(source, name) = module.bindings.get(&self.symbol(id)?)? else {
            return None;
        };
        match (name.as_str(), member) {
            ("*", Some(property)) => Some((source.clone(), property)),
            ("*", None) | (_, Some(_)) => None,
            (_, None) => Some((source.clone(), name.clone())),
        }
    }
}

pub(super) fn parse(path: &Path, source: &str) -> Result<Module, String> {
    let mut module = Module::default();
    if crate::json::is_json(path) {
        module.exports.insert(
            "default".into(),
            Expr::Value(crate::json::parse(source.as_bytes())?),
        );
        return Ok(module);
    }
    let arena = Allocator::default();
    let ty = SourceType::from_path(path).map_err(|e| e.to_string())?;
    let parsed = Parser::new(&arena, source, ty).parse();
    if let Some(error) = parsed.errors.first() {
        return Err(error.to_string());
    }
    let program = parsed.program;
    let data = SemanticBuilder::new().build(&program);
    let scope = data.semantic.scoping();
    let reader = Reader {
        scope,
        source,
        lines: std::iter::once(0)
            .chain(source.match_indices('\n').map(|(i, _)| i + 1))
            .collect(),
    };

    for statement in &program.body {
        match statement {
            Statement::ImportDeclaration(import) if !import.import_kind.is_type() => {
                let from = import.source.value.to_string();
                let mut runtime = import.specifiers.as_ref().is_none_or(|s| s.is_empty());
                for spec in import.specifiers.iter().flatten() {
                    let (local, name) = match spec {
                        ImportDeclarationSpecifier::ImportSpecifier(s)
                            if s.import_kind.is_type() =>
                        {
                            continue;
                        }
                        ImportDeclarationSpecifier::ImportSpecifier(s) => {
                            (&s.local, s.imported.name().to_string())
                        }
                        ImportDeclarationSpecifier::ImportNamespaceSpecifier(s) => {
                            (&s.local, "*".into())
                        }
                        ImportDeclarationSpecifier::ImportDefaultSpecifier(s) => {
                            (&s.local, "default".into())
                        }
                    };
                    runtime = true;
                    if let Some(id) = local.symbol_id.get() {
                        module.bindings.insert(id, Expr::Import(from.clone(), name));
                    }
                }
                if runtime {
                    module.sources.push(from);
                }
            }
            Statement::ExportNamedDeclaration(export) if !export.export_kind.is_type() => {
                if let Some(Declaration::VariableDeclaration(vars)) = &export.declaration {
                    for var in &vars.declarations {
                        if let BindingPattern::BindingIdentifier(id) = &var.id
                            && let Some(symbol) = id.symbol_id.get()
                        {
                            module
                                .exports
                                .insert(id.name.to_string(), Expr::Ref(symbol));
                        }
                    }
                }
                for spec in &export.specifiers {
                    if spec.export_kind.is_type() {
                        continue;
                    }
                    let value = if let Some(from) = &export.source {
                        module.sources.push(from.value.to_string());
                        Expr::Import(from.value.to_string(), spec.local.name().to_string())
                    } else if let Some(id) =
                        scope.get_root_binding(spec.local.name().as_str().into())
                    {
                        Expr::Ref(id)
                    } else {
                        continue;
                    };
                    module
                        .exports
                        .insert(spec.exported.name().to_string(), value);
                }
            }
            Statement::ExportAllDeclaration(export) if !export.export_kind.is_type() => {
                module.sources.push(export.source.value.to_string())
            }
            Statement::ExportDefaultDeclaration(export) => {
                if let Some(expr) = export.declaration.as_expression() {
                    module
                        .exports
                        .insert("default".into(), reader.expr(expr, 0));
                }
            }
            _ => {}
        }
    }
    let mut mutations = Vec::new();
    for node in data.semantic.nodes().iter() {
        let written = match node.kind() {
            AstKind::AssignmentExpression(expr) => expr.left.as_member_expression(),
            AstKind::UpdateExpression(expr) => expr.argument.as_member_expression(),
            AstKind::UnaryExpression(expr) if expr.operator == UnaryOperator::Delete => {
                expr.argument.get_member_expr()
            }
            AstKind::CallExpression(expr) => expr.callee.get_member_expr().filter(|member| {
                matches!(
                    member.static_property_name(),
                    Some(
                        "push"
                            | "pop"
                            | "shift"
                            | "unshift"
                            | "splice"
                            | "sort"
                            | "reverse"
                            | "fill"
                            | "copyWithin"
                    )
                )
            }),
            _ => None,
        };
        if let Some(member) = written {
            let mut base = member.object();
            while let Some(parent) = base.get_member_expr() {
                base = parent.object();
            }
            if let Some(symbol) = base
                .get_identifier_reference()
                .and_then(|id| reader.symbol(id))
            {
                mutations.push((symbol, node.kind().span().start));
            }
        }

        match node.kind() {
            AstKind::VariableDeclarator(var) if var.kind == VariableDeclarationKind::Const => {
                if let BindingPattern::BindingIdentifier(id) = &var.id
                    && let Some(symbol) = id.symbol_id.get()
                    && let Some(init) = &var.init
                {
                    module.bindings.insert(symbol, reader.expr(init, 0));
                }
            }
            AstKind::CallExpression(call) => {
                let Some((from, imported)) = reader.call(&call.callee, &module) else {
                    continue;
                };
                let (line, column) = reader.position(call.span.start);
                let arguments = call
                    .arguments
                    .iter()
                    .map(|arg| {
                        arg.as_expression()
                            .map(|expr| reader.expr(expr, 0))
                            .unwrap_or_else(|| {
                                Expr::Spread(Box::new(
                                    reader.dynamic(arg.span().start, "spread argument"),
                                ))
                            })
                    })
                    .collect();
                module.calls.push(Call {
                    from,
                    imported,
                    line,
                    column,
                    arguments,
                });
            }
            _ => {}
        }
    }
    for (symbol, start) in mutations {
        module
            .bindings
            .insert(symbol, reader.dynamic(start, "mutated data is not static"));
    }
    Ok(module)
}
