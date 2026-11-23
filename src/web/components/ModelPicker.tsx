import type { Job } from '@shared/book';
import type { ProviderOption } from '@shared/api';
import type { ModelChoice } from '@shared/book';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';

const JOB_LABELS: Record<Job, string> = { understand: 'Reads photos', plan: 'Plans layout', art: 'Paints cover art' };
const encode = (c: ModelChoice) => `${c.provider}::${c.model}`;

export function ModelPicker({ job, options, value, onChange, label }: {
  job: Job;
  /** Overrides the default row label. */
  label?: string;
  options: ProviderOption[];
  value: ModelChoice;
  onChange: (c: ModelChoice) => void;
}) {
  const disabled = options.filter((o) => o.disabledReason || o.models.length === 0);
  return (
    <div className="space-y-1.5">
      <Label htmlFor={`model-${job}`} className="text-xs uppercase tracking-wider text-muted-foreground">{label ?? JOB_LABELS[job]}</Label>
      <Select
        value={encode(value)}
        onValueChange={(v) => {
          const [provider, ...rest] = v.split('::');
          onChange({ provider: provider as ModelChoice['provider'], model: rest.join('::') });
        }}
      >
        <SelectTrigger id={`model-${job}`} className="w-full bg-card"><SelectValue placeholder="Choose a model" /></SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectGroup key={o.provider}>
              <SelectLabel>{o.provider}</SelectLabel>
              {o.models.length === 0 && (
                <SelectItem value={`${o.provider}::none`} disabled>{o.disabledReason ?? 'No models available'}</SelectItem>
              )}
              {o.models.map((m) => <SelectItem key={m.id} value={`${o.provider}::${m.id}`}>{m.label}</SelectItem>)}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      {disabled.map((o) => (
        <p key={o.provider} className="text-xs text-muted-foreground">{o.disabledReason ?? `${o.provider} has no models for this job`}</p>
      ))}
    </div>
  );
}
