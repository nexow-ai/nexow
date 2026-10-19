import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsChatTodoList from '~/components/widgets/chat/TodoList.vue'

describe('WidgetsChatTodoList', () => {
  it('draws the three states with their glyphs and updates in place', async () => {
    const w = await mountSuspended(WidgetsChatTodoList, {
      props: { items: [{ text: 'probe', status: 'done' }, { text: 'write', status: 'in_progress' }, { text: 'wire', status: 'pending' }] }
    })
    expect(w.findAll('.wc-todo-glyph').map((g) => g.text())).toEqual(['☒', '◐', '☐'])
    expect(w.findAll('.wc-todo-item')[1]!.classes()).toContain('wc-todo-item--in-progress')
    await w.setProps({ items: [{ text: 'probe', status: 'done' }, { text: 'write', status: 'done' }, { text: 'wire', status: 'in_progress' }] })
    expect(w.findAll('.wc-todo-glyph').map((g) => g.text())).toEqual(['☒', '☒', '◐'])
  })
})
