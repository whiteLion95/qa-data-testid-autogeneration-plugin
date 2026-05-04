# QA Data-TestID Autogeneration

Nuxt module for automatically generating `data-testid` attributes on interactive elements. This module intelligently instruments your Vue templates with test IDs based on element types, content, and context.

## Features

- ✨ **Auto-instruments interactive elements** - buttons, inputs, links, selects, and more
- 🎨 **Ant Design Vue support** - recognizes all ADV components
- 🌐 **Smart translation** - converts Russian labels to English slugs automatically
- 🎯 **Context-aware naming** - generates meaningful test IDs based on element content
- 📱 **Accessibility aware** - respects ARIA roles and semantic HTML

## Supported Elements

### Native HTML
- `button`, `input`, `select`, `textarea`, `label`, `details`, `summary`, `dialog`, etc.

### Ant Design Vue
- `a-button`, `a-input`, `a-select`, `a-checkbox`, `a-radio`, `a-date-picker`, and more

### Routing
- `nuxt-link`, `router-link`

## Installation

```bash
npm install @amanat/qa-data-testid-autogeneration
```

## Usage

Add to your `nuxt.config.ts`:

```typescript
export default defineNuxtConfig({
  modules: ['@amanat/qa-data-testid-autogeneration']
})
```

### Example

Before:
```vue
<template>
  <button @click="login">Login</button>
  <input v-model="email" placeholder="Enter email" />
</template>
```

After (automatic):
```vue
<template>
  <button data-testid="login" @click="login">Login</button>
  <input data-testid="input-email" v-model="email" placeholder="Enter email" />
</template>
```

## Configuration

You can customize the module behavior in your `nuxt.config.ts`:

```typescript
export default defineNuxtConfig({
  modules: [
    ['@amanat/qa-data-testid-autogeneration', {
      // Module options here
    }]
  ]
})
```

## How It Works

1. **Analyzes element tags** - identifies interactive components
2. **Extracts meaningful names** - from text content, labels, or attributes
3. **Translates to English** - converts Russian text to English slugs
4. **Generates test IDs** - adds `data-testid` attributes automatically

## Testing

Use the generated test IDs in your Cypress, Playwright, or Vitest tests:

```typescript
cy.get('[data-testid="login"]').click()
cy.get('[data-testid="input-email"]').type('test@example.com')
```

## License

MIT
