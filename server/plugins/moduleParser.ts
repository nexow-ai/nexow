// Give every widget build on the server a syntax check that works in a Worker, where the
// browser's `new Function` one is refused and used to pass everything. See ~/codegen/moduleParser.
import { installAcornParser } from '../../app/codegen/moduleParser'

export default defineNitroPlugin(() => {
  installAcornParser()
})
