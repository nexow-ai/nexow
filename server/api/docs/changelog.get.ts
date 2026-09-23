// Public changelog pages. The Vue route only SSRs the first slice; older
// releases load through this endpoint so /docs/changelog is not a 500 KB HTML
// dump of the whole semantic-release history.
import { CHANGELOG_PAGE_SIZE } from '../../../app/utils/parseChangelog'
import { changelogPage } from '../../utils/changelogSource'

export default defineEventHandler((event) => {
  const query = getQuery(event)
  const offset = Number(query.offset) || 0
  const limit = Number(query.limit) || CHANGELOG_PAGE_SIZE
  setResponseHeader(event, 'cache-control', 'public, max-age=60')
  return changelogPage(offset, limit)
})
