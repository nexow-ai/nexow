// The Data tab picks its body from the ACTIVE tree: an app widget's collections
// (AppDataTab), or the records a backend-less widget's Public API stores (ApiRecordsTab).
// Until the version is read, a skeleton — the placeholder tree is never an app, and
// mounting ApiRecordsTab for an app's first frames would ask the wrong table.
import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import DataTab from '~/components/widgets/DataTab.vue'

const stubs = {
  WidgetsAppDataTab: {
    props: ['widgetId', 'files', 'lineageId'],
    template: '<div class="app-data-stub" :data-lineage="lineageId" />'
  },
  WidgetsApiRecordsTab: {
    props: ['widgetId', 'lineageId', 'spec'],
    template: '<div class="api-records-stub" :data-lineage="lineageId" :data-spec="spec ? spec.controllers.length : \'none\'" />'
  }
}

const PLAIN = [{ path: 'index.js', code: 'export function render(){}' }]
const APP = [
  { path: 'index.js', code: 'export function render(){}' },
  { path: 'app.json', code: JSON.stringify({ version: 1, slug: 'desk', name: 'Desk' }) },
  { path: 'backend/index.js', code: 'export default {}' }
]

function mount(props: Record<string, unknown>) {
  return mountSuspended(DataTab, { props: { widgetId: 'w1', files: PLAIN, lineageId: 'lin-1', ...props }, global: { stubs } })
}

describe('DataTab', () => {
  it('an app widget gets its backend collections', async () => {
    const wrapper = await mount({ files: APP })
    expect(wrapper.get('.app-data-stub').attributes('data-lineage')).toBe('lin-1')
    expect(wrapper.find('.api-records-stub').exists()).toBe(false)
  })

  it('a widget without a backend gets its Public API records, with the spec', async () => {
    const wrapper = await mount({ apiSpec: { version: 1, controllers: [{ name: 'c', endpoints: [] }] } })
    const stub = wrapper.get('.api-records-stub')
    expect(stub.attributes('data-lineage')).toBe('lin-1')
    expect(stub.attributes('data-spec')).toBe('1')
    expect(wrapper.find('.app-data-stub').exists()).toBe(false)
  })

  it('holds a skeleton until the active version is read', async () => {
    const wrapper = await mount({ loading: true, files: APP })
    expect(wrapper.find('.data-tab-skeleton').exists()).toBe(true)
    expect(wrapper.find('.app-data-stub').exists()).toBe(false)
    expect(wrapper.find('.api-records-stub').exists()).toBe(false)
  })
})
