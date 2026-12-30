'use client';

import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';

interface Props {
  options: string[];
  onChange: (next: string[]) => void;
}

const iconButton =
  'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-gray-500 transition hover:bg-gray-100 hover:text-gray-800 disabled:cursor-not-allowed disabled:opacity-30';

export default function PlaybookOptionsEditor({ options, onChange }: Props) {
  const setText = (index: number, text: string) =>
    onChange(options.map((value, i) => (i === index ? text : value)));
  const remove = (index: number) => onChange(options.filter((_, i) => i !== index));
  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= options.length) return;
    const next = [...options];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };

  return (
    <div>
      <ul className="space-y-2">
        {options.map((text, index) => (
          <li key={index} className="flex items-center gap-1.5">
            <input
              type="text"
              aria-label={`Option ${index + 1}`}
              value={text}
              onChange={(e) => setText(index, e.target.value)}
              placeholder={`Option ${index + 1}`}
              className="h-9 min-w-0 flex-1 rounded-md border border-gray-200 bg-white px-3 text-sm text-gray-900 outline-none transition focus:border-[#3CCED7] focus:ring-2 focus:ring-[#3CCED7]/30"
            />
            <button
              type="button"
              aria-label={`Move option ${index + 1} up`}
              disabled={index === 0}
              onClick={() => move(index, -1)}
              className={iconButton}
            >
              <ArrowUp className="h-4 w-4" />
            </button>
            <button
              type="button"
              aria-label={`Move option ${index + 1} down`}
              disabled={index === options.length - 1}
              onClick={() => move(index, 1)}
              className={iconButton}
            >
              <ArrowDown className="h-4 w-4" />
            </button>
            <button
              type="button"
              aria-label={`Remove option ${index + 1}`}
              onClick={() => remove(index)}
              className={iconButton}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => onChange([...options, ''])}
        className="mt-2 inline-flex items-center gap-1 text-[13px] font-medium text-[#1fa8b1] hover:underline"
      >
        <Plus className="h-3.5 w-3.5" />
        Add option
      </button>
    </div>
  );
}
