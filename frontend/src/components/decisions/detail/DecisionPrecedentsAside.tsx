'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { DecisionAPI } from '@/lib/api/decisionApi';
import { useBuildUrl } from '@/lib/buildUrl';
import type { DecisionPrecedent } from '@/types/decision';
import { QualityBadge } from './DecisionReviewsSection';

interface Props {
  decisionId: number | string | null;
  projectId: number | string | null;
  refreshKey?: string;
}

export default function DecisionPrecedentsAside({ decisionId, projectId, refreshKey }: Props) {
  const buildUrl = useBuildUrl();
  const [items, setItems] = useState<DecisionPrecedent[] | null>(null);

  useEffect(() => {
    if (!decisionId) return;
    let cancelled = false;
    DecisionAPI.getPrecedents(decisionId, projectId)
      .then((res) => !cancelled && setItems(res.items))
      .catch(() => !cancelled && setItems([]));
    return () => {
      cancelled = true;
    };
  }, [decisionId, projectId, refreshKey]);

  return (
    <Accordion
      type="single"
      collapsible
      defaultValue="precedents"
      className="rounded-lg bg-white px-4 shadow-sm ring-1 ring-gray-100 sm:rounded-xl"
    >
      <AccordionItem value="precedents" className="border-0">
        <AccordionTrigger className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 hover:no-underline">
          Precedents{items?.length ? ` (${items.length})` : ''}
        </AccordionTrigger>
        <AccordionContent>
          {items?.length === 0 && <p className="text-xs text-gray-400">No similar past decisions yet.</p>}
          <ul className="space-y-3">
            {items?.map((p) => (
              <li key={p.id} className="space-y-1 border-b border-gray-100 pb-3 last:border-0 last:pb-0">
                <div className="flex items-start justify-between gap-2">
                  <Link
                    href={buildUrl(`/decisions/${p.slug}`)}
                    className="min-w-0 break-words text-sm font-medium text-gray-900 transition hover:text-[#3CCED7]"
                  >
                    {p.title || 'Untitled'}
                  </Link>
                  {p.reviewQuality && <QualityBadge quality={p.reviewQuality} />}
                </div>
                {p.selectedOptionText && (
                  <p className="break-words text-xs text-gray-700">Chose: {p.selectedOptionText}</p>
                )}
                <p className="text-[11px] text-gray-500">Matched: {p.matchedReasons.join(', ')}</p>
              </li>
            ))}
          </ul>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}
