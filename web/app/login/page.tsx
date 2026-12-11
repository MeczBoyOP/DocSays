import type { Metadata } from "next";
import { AuthForm } from "@/components/AuthForm";
import { AuthShowcase } from "@/components/AuthShowcase";

export const metadata: Metadata = { title: "Log in" };

export default function LoginPage() {
  return <AuthForm mode="login" aside={<AuthShowcase />} />;
}