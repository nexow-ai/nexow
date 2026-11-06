import { defineEventHandler } from 'h3'
import { serveProtectedResourceMetadata } from '../../../utils/mcp/metadataRoute'

export default defineEventHandler(serveProtectedResourceMetadata)
