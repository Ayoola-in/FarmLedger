import { Backspace } from '@phosphor-icons/react';
import { useCallback, useEffect, useState } from 'react';
import { display, evaluate, press, toKeys } from '../domain/calculator';
import { PageHead } from '../ui/kit';

const KEYS = ['C', 'back', '%', '÷', '7', '8', '9', '×', '4', '5', '6', '−', '1', '2', '3', '+', '0', '00', '.', '='];
const NAMES: Record<string, string> = { C: 'Clear', back: 'Delete last', '%': 'Percent', '÷': 'Divide', '×': 'Multiply', '−': 'Subtract', '+': 'Add', '=': 'Equals', '.': 'Point' };
const KEYBOARD: Record<string, string> = { '*': '×', x: '×', '/': '÷', '-': '−', Enter: '=', '=': '=', Backspace: 'back', Delete: 'C', c: 'C', ',': '.' };
const MAX_LENGTH = 60;

export default function Calculator() {
  const [state, setState] = useState<{ sum: string; done: string | null; error: boolean }>({ sum: '', done: null, error: false });

  const tap = useCallback((key: string) => setState((s) => {
    if (key === '=') {
      const answer = evaluate(s.sum);
      if (answer === null) return { ...s, error: s.sum !== '' };
      return { sum: toKeys(answer), done: s.sum, error: false };
    }
    // After an answer, a digit starts a new sum and an operator carries on from it.
    const from = s.done !== null && /^[\d.]/.test(key) ? '' : s.sum;
    const sum = (key === '00' ? ['0', '0'] : [key]).reduce(press, from);
    return { sum: sum.length > MAX_LENGTH ? s.sum : sum, done: null, error: false };
  }), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
      const key = KEYBOARD[e.key] ?? e.key;
      if (!KEYS.includes(key)) return;
      // Enter on a link or another button should still press that.
      if (e.key === 'Enter' && document.activeElement?.closest('a, button:not(.calc-key)')) return;
      e.preventDefault();
      tap(key);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [tap]);

  const preview = state.done === null && /\d.*[+−×÷%]/.test(state.sum) ? evaluate(state.sum) : null;
  return (
    <div className="stack-lg">
      <PageHead title="Calculator" />
      <section className="card calc" aria-label="Calculator">
        <div className="calc-screen">
          <div className="calc-sum num">{state.done !== null ? `${display(state.done)} =` : ' '}</div>
          <output className="calc-value num" aria-live="polite" aria-label="Sum">{display(state.sum) || '0'}</output>
          <div className="calc-sum num" role="status">{state.error ? 'That sum has no answer' : preview !== null ? `= ${display(toKeys(preview))}` : ' '}</div>
        </div>
        <div className="calc-keys">
          {KEYS.map((key) => (
            <button key={key} type="button" aria-label={NAMES[key]} className={`calc-key ${key === '=' ? 'equals' : /[\d.]/.test(key) ? '' : 'op'}`} onClick={() => tap(key)}>
              {key === 'back' ? <Backspace size={22} /> : key}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
