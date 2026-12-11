import type { SchemaDescription } from 'yup';
import { decisionFieldSchema } from '@/components/decisions/decisionValidation';

// The limit comes from the schema, so 255 is only written once.
const maxLength = (decisionFieldSchema.fields.title.describe() as SchemaDescription).tests.find(
  (test) => test.name === 'max',
)?.params?.max as number;

/** Shows "230/255" once the title is within 10% of the limit, as other long inputs do. */
export default function DecisionTitleCounter({ title }: { title: string }) {
  if (title.length <= maxLength * 0.9) return null;
  return (
    <p className="mt-1 text-right text-[11px] text-gray-400">
      {title.length}/{maxLength}
    </p>
  );
}
