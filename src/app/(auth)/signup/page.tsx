import type { Metadata } from "next";
import { Suspense } from "react";
import { SignupForm } from "../auth-forms";

export const metadata: Metadata = { title: "Create account" };

export default function Page() {
  return (
    <Suspense>
      <SignupForm />
    </Suspense>
  );
}
