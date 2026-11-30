'use client';
import * as S from '@radix-ui/react-switch';

export function Switch(props: { checked: boolean; onCheckedChange: (v: boolean) => void; id?: string; disabled?: boolean }) {
  return (
    <S.Root
      {...props}
      className="relative h-5 w-9 shrink-0 rounded-full border border-line-strong bg-raised transition-colors data-[state=checked]:border-accent/60 data-[state=checked]:bg-accent/30 disabled:opacity-40"
    >
      <S.Thumb className="block size-3.5 translate-x-0.5 rounded-full bg-muted transition-transform data-[state=checked]:translate-x-[18px] data-[state=checked]:bg-ink" />
    </S.Root>
  );
}
