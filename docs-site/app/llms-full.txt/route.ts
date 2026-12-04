import { llmsFull } from '@/lib/llms'

export const dynamic = 'force-static'

export function GET(): Promise<Response> {
  return llmsFull()
}
