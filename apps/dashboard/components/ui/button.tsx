import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ButtonHTMLAttributes } from 'react';
import { cn } from '@/lib/format';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-[13px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-3.5 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-ink text-base hover:bg-white',
        default: 'border border-line-strong bg-raised text-ink hover:border-faint hover:bg-[#20252e]',
        ghost: 'text-ink-2 hover:bg-raised hover:text-ink',
        danger: 'border border-st-failed/40 bg-st-failed/10 text-st-failed hover:bg-st-failed/20',
        approve: 'border border-st-done/40 bg-st-done/10 text-st-done hover:bg-st-done/20',
      },
      size: { sm: 'h-7 px-2.5', md: 'h-8 px-3', icon: 'size-7' },
    },
    defaultVariants: { variant: 'default', size: 'md' },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export function Button({ className, variant, size, asChild, ...props }: ButtonProps) {
  const Comp = asChild ? Slot : 'button';
  return <Comp className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
