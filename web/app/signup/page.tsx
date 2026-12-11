import type { Metadata } from "next";
import { AuthForm } from "@/components/AuthForm";
import { AuthShowcase } from "@/components/AuthShowcase";

export const metadata: Metadata = { title: "Create account" };

export default function SignupPage() {
  return <AuthForm mode="signup" aside={<AuthShowcase />} />;
}