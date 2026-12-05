import { Suspense } from "react";
import { DecisionsScreen } from "@/components/DecisionsScreen";

export default function Page() {
  return (
    <Suspense>
      <DecisionsScreen />
    </Suspense>
  );
}
