'use client';

interface DieSelectProps {
  sides: number;
  value: string;
  onChange: (value: string) => void;
  className?: string;
  disabled?: boolean;
  required?: boolean;
  autoFocus?: boolean;
}

export function DieSelect({
  sides,
  value,
  onChange,
  className = '',
  disabled,
  required,
  autoFocus,
}: DieSelectProps) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={`rounded-md border border-input bg-background px-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring ${className}`}
      disabled={disabled}
      required={required}
      autoFocus={autoFocus}
    >
      <option value="">—</option>
      {Array.from({ length: sides }, (_, i) => i + 1).map((n) => (
        <option key={n} value={n}>{n}</option>
      ))}
    </select>
  );
}
