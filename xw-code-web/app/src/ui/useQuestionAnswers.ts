import { useState, type ChangeEvent } from 'react'

type Answer = { source: 'choice' | 'custom'; value: string }

/** Matching a label while typing (including IME preedit) must never select a radio. */
export function useQuestionAnswers() {
  const [answers, setAnswers] = useState(() => new Map<string, Answer>())
  const [composing, setComposing] = useState(false)
  const write = (id: string, answer: Answer) => setAnswers(previous => new Map(previous).set(id, answer))
  const custom = (id: string, value: string) => write(id, { source: 'custom', value })
  const endComposition = () => setComposing(false)
  return {
    composing,
    custom,
    value: (id: string) => answers.get(id)?.value ?? '',
    choice(id: string, value: string) {
      const answer = answers.get(id)
      return {
        name: id,
        checked: answer?.source === 'choice' && answer.value === value,
        onChange: () => write(id, { source: 'choice', value }),
      }
    },
    input(id: string) {
      const answer = answers.get(id)
      return {
        value: answer?.source === 'custom' ? answer.value : '',
        onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => custom(id, event.currentTarget.value),
        onCompositionStart: () => setComposing(true),
        onCompositionEnd: endComposition,
        onBlur: endComposition,
      }
    },
  }
}
