# Primal Engine

TypeScript project containing the Primal Engine core modules and integration tests.

## Project structure

```text
.
├── src/
│   └── core/
│       ├── circadian-engine.ts
│       ├── plan-generator.ts
│       └── types.ts
├── tests/
│   └── golden-path.integration.test.ts
├── package.json
├── tsconfig.json
└── README.md
```

## Requirements

- Node.js 20 or later
- npm

## Install

```bash
npm install
```

## Check the TypeScript files

```bash
npm run typecheck
```

## Run the integration tests

```bash
npm test
```

## Run both checks

```bash
npm run check
```

## Notes

The project configuration uses TypeScript and `tsx` with Node's built-in test
runner. The existing source and test files were not changed. If the integration
test imports a different test framework or requires additional runtime packages,
the dependencies and test script should be adjusted to match those imports.
