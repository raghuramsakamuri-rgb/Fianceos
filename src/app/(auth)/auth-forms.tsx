"use client";

import * as React from "react";
import Link from "next/link";
import { useActionState } from "react";
import { useSearchParams } from "next/navigation";
import { Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  forgotPasswordAction,
  loginAction,
  resetPasswordAction,
  signupAction,
  startDemoAction,
  type AuthState,
} from "@/app/actions/auth";

function FormMessage({ state }: { state: AuthState }) {
  if (!state) return null;
  if (state.error)
    return (
      <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
        {state.error}
      </p>
    );
  if (state.message)
    return (
      <div role="status" className="rounded-lg border border-success/30 bg-success-soft px-3 py-2 text-xs text-success">
        {state.message}
        {state.devResetLink ? (
          <Link href={state.devResetLink} className="mt-1 block font-medium underline">
            Open reset link
          </Link>
        ) : null}
      </div>
    );
  return null;
}

function Field({ id, label, children, hint }: { id: string; label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <Label htmlFor={id}>{label}</Label>
        {hint}
      </div>
      {children}
    </div>
  );
}

const DEMO_PERSONAS = [
  { value: "owner", label: "Business owner" },
  { value: "operator", label: "FinanceOS operator" },
  { value: "ca", label: "CA reviewer" },
  { value: "admin", label: "FinanceOS admin" },
] as const;

export function DemoButton() {
  const [state, action, pending] = useActionState(startDemoAction, null);
  return (
    <form action={action} className="space-y-2">
      <fieldset className="grid grid-cols-2 gap-1.5" disabled={pending}>
        <legend className="mb-1.5 text-[11px] text-muted-foreground">Explore the demo as</legend>
        {DEMO_PERSONAS.map((p, i) => (
          <label key={p.value} className="flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-xs transition-colors hover:bg-secondary has-[:checked]:border-brand has-[:checked]:bg-brand-soft/50">
            <input type="radio" name="persona" value={p.value} defaultChecked={i === 0} className="accent-[var(--brand)]" />
            {p.label}
          </label>
        ))}
      </fieldset>
      <Button type="submit" variant="outline" className="h-10 w-full" disabled={pending}>
        {pending ? <Loader2 className="animate-spin" /> : <Sparkles className="text-brand" />}
        {pending ? "Preparing demo workspace…" : "Explore the demo company"}
      </Button>
      <p className="text-center text-[11px] text-muted-foreground">Acme Commerce Pvt. Ltd. and Bluewave Foods LLP — fictional data, clearly labelled.</p>
      <FormMessage state={state} />
    </form>
  );
}

export function LoginForm() {
  const params = useSearchParams();
  const [state, action, pending] = useActionState(loginAction, null);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-navy">Sign in</h1>
        <p className="mt-1 text-sm text-muted-foreground">Welcome back to FinanceOS.</p>
      </div>
      <form action={action} className="space-y-4">
        <input type="hidden" name="next" value={params.get("next") ?? ""} />
        <Field id="email" label="Work email">
          <Input id="email" name="email" type="email" autoComplete="email" required className="h-10" />
        </Field>
        <Field
          id="password"
          label="Password"
          hint={
            <Link href="/forgot-password" className="text-xs text-brand hover:underline">
              Forgot password?
            </Link>
          }
        >
          <Input id="password" name="password" type="password" autoComplete="current-password" required className="h-10" />
        </Field>
        <FormMessage state={state} />
        <Button type="submit" className="h-10 w-full" disabled={pending}>
          {pending ? <Loader2 className="animate-spin" /> : null}
          Sign in
        </Button>
      </form>
      <div className="flex items-center gap-3 text-[11px] text-muted-foreground uppercase">
        <Separator className="flex-1" />
        or
        <Separator className="flex-1" />
      </div>
      <DemoButton />
      <p className="text-center text-sm text-muted-foreground">
        New to FinanceOS?{" "}
        <Link href="/signup" className="font-medium text-brand hover:underline">
          Create an account
        </Link>
      </p>
    </div>
  );
}

export function SignupForm() {
  const [state, action, pending] = useActionState(signupAction, null);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-navy">Create your account</h1>
        <p className="mt-1 text-sm text-muted-foreground">Business owners and CA firms both start here.</p>
      </div>
      <form action={action} className="space-y-4">
        <Field id="fullName" label="Full name">
          <Input id="fullName" name="fullName" autoComplete="name" required className="h-10" />
        </Field>
        <Field id="email" label="Work email">
          <Input id="email" name="email" type="email" autoComplete="email" required className="h-10" />
        </Field>
        <Field id="password" label="Password">
          <Input id="password" name="password" type="password" autoComplete="new-password" required minLength={10} className="h-10" />
        </Field>
        <p className="text-[11px] text-muted-foreground">At least 10 characters, including a letter and a number.</p>
        <FormMessage state={state} />
        <Button type="submit" className="h-10 w-full" disabled={pending}>
          {pending ? <Loader2 className="animate-spin" /> : null}
          Create account
        </Button>
      </form>
      <p className="text-center text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link href="/login" className="font-medium text-brand hover:underline">
          Sign in
        </Link>
      </p>
    </div>
  );
}

export function ForgotForm() {
  const [state, action, pending] = useActionState(forgotPasswordAction, null);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-navy">Reset your password</h1>
        <p className="mt-1 text-sm text-muted-foreground">We&apos;ll send a secure link to your email.</p>
      </div>
      <form action={action} className="space-y-4">
        <Field id="email" label="Work email">
          <Input id="email" name="email" type="email" autoComplete="email" required className="h-10" />
        </Field>
        <FormMessage state={state} />
        <Button type="submit" className="h-10 w-full" disabled={pending}>
          {pending ? <Loader2 className="animate-spin" /> : null}
          Send reset link
        </Button>
      </form>
      <p className="text-center text-sm">
        <Link href="/login" className="text-brand hover:underline">
          Back to sign in
        </Link>
      </p>
    </div>
  );
}

export function ResetForm() {
  const params = useSearchParams();
  const [state, action, pending] = useActionState(resetPasswordAction, null);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-navy">Choose a new password</h1>
      </div>
      <form action={action} className="space-y-4">
        <input type="hidden" name="token" value={params.get("token") ?? ""} />
        <input type="hidden" name="email" value={params.get("email") ?? ""} />
        <Field id="password" label="New password">
          <Input id="password" name="password" type="password" autoComplete="new-password" required minLength={10} className="h-10" />
        </Field>
        <Field id="confirm" label="Confirm password">
          <Input id="confirm" name="confirm" type="password" autoComplete="new-password" required className="h-10" />
        </Field>
        <FormMessage state={state} />
        <Button type="submit" className="h-10 w-full" disabled={pending}>
          {pending ? <Loader2 className="animate-spin" /> : null}
          Update password
        </Button>
      </form>
    </div>
  );
}
