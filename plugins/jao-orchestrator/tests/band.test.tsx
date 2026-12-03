import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'jao-orchestrator',
  component: 'AbovePrompt',
  requestId: 'band',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 6,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 6 },
    view: {},
  },
} as const

test('before any decision the band says the router is ready, and offers numbers and hide', async ($, on) => {
  // Nothing sits beneath the plugin: each hook here stands for the engine.
  on('command.register', () => ({ value: { command: 'jao' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('store.get', () => ({ value: undefined }))
  on('state.get', () => ({ value: { value: undefined, version: 0 } }))
  on('env.get', () => ({ value: undefined }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  const head = await ui.find({ type: 'Text', text: /JAO/ })
  expect(head).toBeDefined()
  expect(head?.text).toContain('준비')
  expect(await ui.find({ type: 'Button', text: /숨기기/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /숫자/ })).toBeDefined()
  await ui.unmount()
})

test('a survey holds the band: the plugin yields to the engine', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })

  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true }, surface: 'terminal' })

  expect((await ui.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
  expect(await ui.find({ type: 'Text', text: /JAO/ })).toBeUndefined()
  await ui.unmount()
})

test('a decision in the band state is drawn as a sentence, with its numbers on request', async ($, on) => {
  const band = {
    decision: {
      kind: 'research',
      kindConf: 0.95,
      advisory: false,
      flags: { heavy: true, risky: false, prose: false, offTopic: false, deep: false, shallow: false },
      placement: 'delegate',
      role: 'scout',
      model: 'haiku',
      effort: 'low',
      confirm: false,
    },
    shadow: false,
    ms: 233,
    numbers: 'kind=research(0.95) depth=1.0 heavy=0.80 risky=0.05 prose=0.10 continuity=0.90',
  }
  on('command.register', () => ({ value: { command: 'jao' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('store.get', () => ({ value: undefined }))
  on('env.get', () => ({ value: undefined }))
  on('state.get', (_, e) => ({ value: { value: JSON.stringify(e).includes('bandNumbers') ? true : band, version: 1 } }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  expect((await ui.find({ type: 'Text', text: /조사/ }))?.text).toBe('JAO ● 조사(확실) → scout 에 위임 (haiku/low), 요약만 받음 · 이유: 읽을 양이 많음')
  expect((await ui.find({ type: 'Text', text: /kind=research/ }))?.text).toBe(band.numbers)
  await ui.unmount()
})
