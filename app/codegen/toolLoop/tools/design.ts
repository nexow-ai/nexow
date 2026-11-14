import type { ToolDef } from '../types'
import { DESIGN_FIELDS } from '../../widgetDesign'
export const SET_DESIGN_TOOL: ToolDef = {
  name: 'set_design',
  description: 'Record a concise product design contract before changing widget files. Infer defaults without confirmation; no private reasoning.',
  input_schema: { type: 'object', properties: Object.fromEntries(DESIGN_FIELDS.map(field => [field, { type: 'string', minLength: 1, maxLength: 400 }])), required: [...DESIGN_FIELDS] },
}
