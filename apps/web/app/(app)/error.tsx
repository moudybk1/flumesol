"use client";

import { useEffect } from "react";
import { Notice } from "@/components/ui";

export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div className="mx-auto max-w-xl p-4 lg:p-6">
      <Notice tone="danger" role="alert" title="This screen stopped working">
        <p>Nothing was sent to a chain by the failure. Reload the screen and try again.</p>
        <button type="button" className="btn btn-quiet mt-3" onClick={() => retry()}>
          Reload this screen
        </button>
      </Notice>
    </div>
  );
}
