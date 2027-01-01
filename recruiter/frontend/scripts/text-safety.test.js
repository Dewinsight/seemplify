const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const ts = require('typescript')

const read = (file) => readFileSync(path.join(__dirname, '..', file), 'utf8')
const run = (source, name) => {
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } })
  const exported = {}
  return new Function('exports', `${outputText}\nreturn ${name}`)(exported)
}

for (const file of ['lib/candidate-portal/brand.ts', '../candidates/lib/brand.ts']) {
  test(`${file}: the brand follows the end of the address`, () => {
    const detect = run(read(file), 'detectCandidateBrandFromHostname')
    const ibom = detect('ibom.aiinnigeria.com')
    const standard = detect('candidate.seemplifyai.com')
    assert.notEqual(ibom, standard)
    for (const host of ['candidate-ibom.aiinnigeria.com', 'candidate-ibom-dev.aiinnigeria.com', 'candidate.ibom.aiinnigeria.com',
      'candidate-dev.ibom.aiinnigeria.com', 'akwaibom.aiinnigeria.com', 'akwa.aiinnigeria.com', 'jetstone.aiinnigeria.com',
      'Candidate.Ibom.aiinnigeria.com:443']) assert.equal(detect(host), ibom, host)
    for (const host of ['ibom.aiinnigeria.com.example.test', 'ibomXaiinnigeria.com', 'notibom.aiinnigeria.com', '', null]) {
      assert.equal(detect(host), standard, String(host))
    }
  })
}

test('email text is decoded once', () => {
  const source = read('components/ui/email-template-designer.tsx')
  const from = source.indexOf('const decodeHtmlEntities')
  const decode = run(source.slice(from, source.indexOf('const stripHtmlToText')), 'decodeHtmlEntities')
  assert.equal(decode('Tom &amp; Ada &lt;hr&gt; &quot;hi&quot; &#39;x&#x27;'), `Tom & Ada <hr> "hi" 'x'`)
  assert.equal(decode('&amp;lt;b&amp;gt;'), '&lt;b&gt;')
})

test('removing a comment does not leave another behind', () => {
  const source = read('components/MessageRenderer.tsx')
  const from = source.indexOf('const cleanContent')
  const clean = run(source.slice(from, source.indexOf('/**', from)), 'cleanContent')
  assert.equal(clean('Hello <!-- a --> there'), 'Hello  there')
  assert.ok(!clean('x <!-<!-- a -->- secret --> y').includes('secret'))
})
