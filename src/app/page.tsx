import { redirect } from "next/navigation";

/** The proxy routes "/" to /dashboard or /login; this is a static fallback. */
export default function Home() {
  redirect("/login");
}
