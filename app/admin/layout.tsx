import { headers } from "next/headers";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { canAccessAdmin } from "../../lib/office-api.ts";

export default async function AdminLayout({ children }: { children: ReactNode }) {
  if (!await canAccessAdmin(await headers())) notFound();
  return children;
}
