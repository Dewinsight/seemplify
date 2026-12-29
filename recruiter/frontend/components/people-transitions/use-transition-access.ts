"use client";

import { useEffect, useState } from "react";
import { getTransitionAccess, type TransitionAccess } from "@/services/employeeTransitionService";

/** What the signed-in person may do here. `null` while it loads. The server checks again on every request. */
export function useTransitionAccess(enabled = true) {
  const [access, setAccess] = useState<TransitionAccess | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    getTransitionAccess()
      .then((result) => current && setAccess(result))
      .catch((failure) => current && setError(failure.message));
    return () => { current = false; };
  }, [enabled]);
  return { access, error };
}
