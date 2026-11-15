import type { WidgetDesign } from '~/codegen/widgetDesign'

export const widgetDesignFixture = {
  purpose: 'Track the requested dashboard metrics',
  question: 'What is the latest value?',
  primary: 'Latest value with unit and period',
  secondary: 'Source and last update',
  action: 'Refresh',
  sources: 'The requested verified data source',
  units: 'Label every metric unit',
  period: 'Latest available observation',
  freshness: 'Show source timestamp and mark stale data',
  compact: 'Value, label and refresh control',
  expanded: 'Add history and source details',
  states: 'Loading, empty, error and offline with last valid data',
  preservation: 'Keep existing configuration and stored data keys',
  accessibility: 'Readable text, contrast and named keyboard controls'
} satisfies WidgetDesign

export const setDesignToolFixture = {
  type: 'tool_use', id: 'design-1', name: 'set_design', input: widgetDesignFixture
}
