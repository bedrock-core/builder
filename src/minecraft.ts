import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { parseSync } from 'rolldown/utils';
import type { InputTrace } from './cache.ts';

/** Minecraft's packages contain declarations, not executable implementations for Node. */
export async function minecraftModule(name: string, anchor: string, project: string, trace: InputTrace, override?: string) {
  const require = createRequire(anchor);
  const projectRequire = createRequire(join(project, 'package.json'));
  const candidates = [...new Set([...(require.resolve.paths(name) ?? []), ...(projectRequire.resolve.paths(name) ?? [])])];

  await Promise.all(candidates.map(directory => trace.file(join(directory, name, 'package.json'))));

  let manifest: string;

  try {
    manifest = require.resolve(name + '/package.json');
  } catch {
    try {
      manifest = projectRequire.resolve(name + '/package.json');
    } catch (error) {
      throw new Error('Install the TypeScript declarations for ' + name + ' to evaluate it during the build.', { cause: error });
    }
  }

  const metadata = JSON.parse(await readFile(manifest, 'utf8')) as { types?: string; typings?: string };
  const entry = metadata.types ?? metadata.typings ?? 'index.d.ts';
  const declaration = resolve(dirname(manifest), entry);
  const source = await readFile(declaration, 'utf8');

  await Promise.all([trace.file(manifest), trace.file(declaration),
    ...candidates.map(directory => trace.file(resolve(directory, name, entry)))]);

  return { declaration, code: generateMinecraftModule(name, declaration, source, override) };
}

function generateMinecraftModule(name: string, declaration: string, source: string, override?: string): string {
  const exports = new Map<string, string>();
  const instanceMethods = new Map<string, string[]>();
  const objects: { key: string; type?: string }[] = [];
  const { program, errors } = parseSync(declaration, source);

  if (errors.length) {
    throw new Error('Cannot parse Minecraft API declarations in ' + declaration + ': ' + errors[0].message);
  }

  const literal = (node: { start: number; end: number }) => source.slice(node.start, node.end);
  const value = (key: string, fallback: string) => 'export const ' + key + ' = select(' + JSON.stringify(key) + ', () => ' + fallback + ');';

  for (const statement of program.body) {
    if (statement.type !== 'ExportNamedDeclaration' || !statement.declaration) {
      continue;
    }

    const node = statement.declaration;

    if (node.type === 'TSEnumDeclaration') {
      // Rolldown emits JavaScript enum semantics, including numeric reverse mappings.
      exports.set(node.id.name, 'export enum ' + source.slice(node.id.start, node.body.end));
    } else if (node.type === 'ClassDeclaration' && node.id) {
      const key = node.id.name;
      const methods = new Set<string>();
      const properties = new Set<string>();
      const instance = new Set<string>();

      for (const member of node.body.body) {
        if ((member.type !== 'MethodDefinition' && member.type !== 'PropertyDefinition') || member.computed) {
          continue;
        }

        const label = member.key.type === 'Identifier' ? member.key.name : member.key.type === 'Literal' ? String(member.key.value) : undefined;

        if (label === undefined) {
          continue;
        }

        if (member.type === 'MethodDefinition' && member.kind === 'method') {
          (member.static ? methods : instance).add(label);
        } else if (member.static) {
          properties.add(label);
        }
      }

      instanceMethods.set(key, [...instance]);
      exports.set(key, value(key, 'runtimeClass(' + JSON.stringify(key) + ', ' + JSON.stringify([...methods]) + ', ' + JSON.stringify([...properties]) + ')'));
    } else if ((node.type === 'TSDeclareFunction' || node.type === 'FunctionDeclaration') && node.id) {
      const key = node.id.name;

      exports.set(key, value(key, '() => unavailable(' + JSON.stringify(key) + ')'));
    } else if (node.type === 'VariableDeclaration') {
      for (const variable of node.declarations) {
        if (variable.id.type !== 'Identifier') {
          continue;
        }

        const key = variable.id.name;
        const initializer = variable.init;
        const annotation = variable.id.typeAnnotation?.typeAnnotation;
        const constant = initializer ?? (annotation?.type === 'TSLiteralType' ? annotation.literal : undefined);

        if (constant?.type === 'Literal' || (constant?.type === 'UnaryExpression' && constant.argument.type === 'Literal' && ['-', '+'].includes(constant.operator))) {
          exports.set(key, 'export const ' + key + ' = ' + literal(constant) + ';');
        } else {
          const type = annotation?.type === 'TSTypeReference' && annotation.typeName.type === 'Identifier' ? annotation.typeName.name : undefined;

          objects.push({ key, type });
        }
      }
    }
  }

  for (const { key, type } of objects) {
    const events = name === '@minecraft/server' && (key === 'world' || key === 'system');
    const methods = type ? instanceMethods.get(type) ?? [] : [];

    exports.set(key, value(key, 'runtimeObject(' + JSON.stringify(key) + ', ' + events + ', ' + JSON.stringify(methods) + ')'));
  }

  return [
    override ? 'import * as overrides from ' + JSON.stringify(override) + ';' : 'const overrides = {};',
    'const nativeModule = ' + JSON.stringify(name) + ';',
    `function unavailable(member) {
      throw new Error(nativeModule + '.' + member + ' is only available in Minecraft, not during build-time evaluation');
    }
    function select(name, fallback) {
      return Object.hasOwn(overrides, name) ? overrides[name] : fallback();
    }
    function runtimeClass(name, methods, properties) {
      const stub = class {
        constructor() { unavailable(name); }
      };
      Object.defineProperty(stub, 'name', { value: name });
      for (const method of methods) {
        Object.defineProperty(stub, method, { value: () => unavailable(name + '.' + method) });
      }
      for (const property of properties) {
        Object.defineProperty(stub, property, { get: () => unavailable(name + '.' + property) });
      }
      return stub;
    }
    const signals = new Proxy({}, {
      get() { return { subscribe(callback) { return callback; }, unsubscribe() {} }; },
    });
    function runtimeObject(name, events, methods) {
      const target = Object.fromEntries(methods.map(method => [method, () => unavailable(name + '.' + method)]));
      return new Proxy(target, {
        get(target, key, receiver) {
          if (events && (key === 'beforeEvents' || key === 'afterEvents')) { return signals; }
          if (Reflect.has(target, key)) { return Reflect.get(target, key, receiver); }
          unavailable(name + '.' + String(key));
        },
      });
    }`,
    ...exports.values(),
  ].join('\n');
}
