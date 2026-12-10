/**
 * A small JSON Schema validator for the response schemas of `packages/api-contract/openapi.json` (JSON Schema 2020-12 as
 * written by `z.toJSONSchema`). It has no dependency (the tools folder has none): a keyword it does not know throws, so a
 * contract that starts to use a new keyword fails the fixture test instead of passing unchecked.
 */
const KNOWN = new Set([
  "type", "items", "format", "pattern", "enum", "anyOf", "oneOf", "required", "properties", "additionalProperties", "minimum",
  "maximum", "description", "maxLength", "minLength", "const", "deprecated", "propertyNames", "maxItems", "minItems", "$ref",
]);

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);

/** The list of problems of `value` against `schema`, each `path: what`; empty when it is valid. */
export function validate(schema, value, path = "$", root = {}) {
  const errors = [];
  const fail = (what) => errors.push(`${path}: ${what}`);
  if (schema === true || schema === undefined) return errors;
  for (const key of Object.keys(schema)) {
    if (!KNOWN.has(key) && !key.startsWith("x-")) throw new Error(`${path}: the validator does not know the schema keyword «${key}»`);
  }
  if (schema.$ref) return validate(root.resolve(schema.$ref), value, path, root);
  if (schema.anyOf || schema.oneOf) {
    const branches = schema.anyOf ?? schema.oneOf;
    const results = branches.map((b) => validate(b, value, path, root));
    const ok = results.filter((r) => r.length === 0).length;
    if (schema.anyOf ? ok === 0 : ok !== 1) fail(`matches ${ok} of ${branches.length} alternatives: ${results.map((r) => r[0]).join(" | ")}`);
    return errors;
  }
  if ("const" in schema && value !== schema.const) fail(`must be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) fail(`${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = typeOf(value);
    if (!types.some((t) => t === actual || (t === "number" && actual === "integer"))) {
      fail(`is ${actual}, must be ${types.join("|")}`);
      return errors;
    }
  }
  if (typeof value === "string") {
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) fail(`${JSON.stringify(value)} does not match ${schema.pattern}`);
    if (schema.minLength !== undefined && value.length < schema.minLength) fail("too short");
    if (schema.maxLength !== undefined && value.length > schema.maxLength) fail("too long");
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) fail(`${value} < ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) fail(`${value} > ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) fail("too few items");
    if (schema.maxItems !== undefined && value.length > schema.maxItems) fail("too many items");
    if (schema.items) value.forEach((v, i) => errors.push(...validate(schema.items, v, `${path}[${i}]`, root)));
  }
  if (typeOf(value) === "object") {
    const props = schema.properties ?? {};
    for (const key of schema.required ?? []) if (!(key in value)) fail(`missing «${key}»`);
    for (const [key, v] of Object.entries(value)) {
      if (schema.propertyNames) errors.push(...validate(schema.propertyNames, key, `${path}.${key} (name)`, root));
      if (key in props) errors.push(...validate(props[key], v, `${path}.${key}`, root));
      else if (schema.additionalProperties === false) fail(`unknown «${key}»`);
      else if (typeof schema.additionalProperties === "object") errors.push(...validate(schema.additionalProperties, v, `${path}.${key}`, root));
    }
  }
  return errors;
}

/** The 200 (or given) JSON response schema of `method path` in the contract, or throws when there is none. */
export function responseSchema(contract, method, path, status = 200) {
  const op = contract.paths[path]?.[method.toLowerCase()];
  if (!op) throw new Error(`${method} ${path} is not in the contract`);
  const schema = op.responses?.[String(status)]?.content?.["application/json"]?.schema;
  if (!schema) throw new Error(`${method} ${path} has no JSON ${status} response in the contract`);
  return schema;
}

export const rootOf = (contract) => ({
  resolve: (ref) => {
    const name = ref.replace("#/components/schemas/", "");
    const target = contract.components?.schemas?.[name];
    if (!target) throw new Error(`unresolved ${ref}`);
    return target;
  },
});
