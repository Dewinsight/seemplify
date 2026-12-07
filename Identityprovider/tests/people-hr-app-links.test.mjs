import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// SS-9 criterion 1: "People" is one click away from every HR app. Each app has
// its own shell (there is no shared nav component), so pin each one.
const shells = {
  'leave-management': '../../leave-management/frontend/components/Layout.tsx',
  'time-attendance': '../../time-attendance/frontend/components/AppShell.tsx',
  payroll: '../../payroll/frontend/app/layout.tsx',
  performance: '../../performance/frontend/components/Layout.tsx'
}

for (const [app, relative] of Object.entries(shells)) {
  test(`${app} navigation links to the Identity People directory`, () => {
    const source = fs.readFileSync(new URL(relative, import.meta.url), 'utf8')
    assert.match(source, /\$\{(hubUrl|process\.env\.NEXT_PUBLIC_IDP_URL[^}]*)\}\/people`/, `${app} has no People link`)
    assert.match(source, /People/)
  })
}
