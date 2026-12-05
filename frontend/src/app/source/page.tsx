import { Suspense } from "react";
import { SourceView } from "@/components/SourceView";

export default function Page() {
  return (
    <Suspense>
      <SourceView />
    </Suspense>
  );
}
