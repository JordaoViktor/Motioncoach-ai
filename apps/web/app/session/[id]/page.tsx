import { Suspense } from "react";
import { SessionClient } from "./SessionClient";

export default async function SessionPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <Suspense fallback={<div className="p-4 text-sm text-muted-foreground">Carregando...</div>}>
      <SessionClient sessionId={id} />
    </Suspense>
  );
}
