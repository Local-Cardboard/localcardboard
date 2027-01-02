"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import type { CardModal as CardModalComponent } from "../card-modal";
import type { CardModalProps } from "./context";

type ModalComponent = typeof CardModalComponent;

let modal: ModalComponent | undefined;
let modalPending: Promise<ModalComponent | undefined> | undefined;

let content: typeof import("./content").Content | undefined;
let pending: Promise<void> | undefined;

/**
 * Starts loading the card modal shell once. Shared by hover warming, tile clicks, and `<OpenCard>`
 * so Turbopack emits one `CardModal` chunk and concurrent callers share one in-flight import.
 */
export const loadModal = (): Promise<ModalComponent | undefined> => {
  if (modal) return Promise.resolve(modal);
  if (modalPending) return modalPending;
  modalPending = import("../card-modal")
    .then(
      (code) => {
        modal = code.CardModal;
        return modal;
      },
      () => undefined,
    )
    .finally(() => {
      modalPending = undefined;
    });
  return modalPending;
};

/**
 * Starts loading the card modal's body on user intent, without competing with initial images.
 * Next's loader retries a failed load once, then forgets it, so the next call asks again.
 */
export const loadContent = () => {
  if (content) return Promise.resolve();
  if (pending) return pending;
  pending = import("./content")
    .then(
      (code) => {
        content = code.Content;
      },
      () => {},
    )
    .finally(() => {
      pending = undefined;
    });
  return pending;
};

/**
 * Draws nothing. Put it on a page that opens with a card, which needs this code at once. Next names
 * the code it imports in the page's HTML, so it comes with the page's own.
 */
export const ContentAhead = dynamic(
  () => {
    void loadModal();
    void import("./content").then(
      (code) => {
        content = code.Content;
      },
      () => {},
    );
    // Never wait for the code here. React would hold every tap back until it came.
    return Promise.resolve(() => null);
  },
  { loading: () => null },
);

const PATIENCE = 10_000;
const pageAnswers = () =>
  fetch(location.href, { method: "HEAD", signal: AbortSignal.timeout(PATIENCE) }).then(
    ({ ok }) => ok,
    () => false,
  );
const reloaded = () =>
  typeof performance !== "undefined" &&
  performance
    .getEntriesByType("navigation")
    .some((entry) => (entry as PerformanceNavigationTiming).type === "reload");

/**
 * Loads the card modal shell without suspending `<Opened>`, so `/card-details` runs in parallel
 * and offline chunk failures fall back cleanly instead of throwing to the page error boundary.
 */
export function useModal({
  hydrated,
  waitForContent,
}: {
  hydrated: boolean;
  waitForContent: boolean;
}) {
  const canUseSync = hydrated && (!waitForContent || content !== undefined);
  const [Modal, setModal] = useState<ModalComponent | undefined>(() =>
    canUseSync ? modal : undefined,
  );
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (Modal) return;
    let closed = false;
    let patienceExpired = false;
    let recovered = false;

    const finish = (loaded: ModalComponent) => {
      setFailed(false);
      setRetrying(false);
      setModal(() => loaded);
    };

    const recover = async (gone: boolean) => {
      if (recovered) return;
      recovered = true;
      clearTimeout(timer);
      // If the modal shell already loaded while the body chunk stalled, mount the shell so
      // `useContent` can take over body recovery and retry instead of stranding the SSR hero.
      if (modal) {
        finish(modal);
        return;
      }
      const reload = attempt > 0 || (gone && !reloaded());
      const answers = reload && (await pageAnswers());
      if (closed) return;
      if (modal) {
        finish(modal);
        return;
      }
      if (answers) location.reload();
      else {
        setFailed(true);
        setRetrying(false);
      }
    };

    const timer = setTimeout(() => {
      patienceExpired = true;
      void recover(false);
    }, PATIENCE);

    const load = async () => {
      const contentReady = waitForContent ? loadContent() : Promise.resolve();
      const loadedModal = await loadModal();
      if (closed) return;
      if (!loadedModal) {
        await recover(true);
        return;
      }
      // If patience already expired while the shell was delayed, hand off to the shell immediately
      // instead of blocking indefinitely on a stalled body chunk.
      if (!patienceExpired) {
        await contentReady;
        if (closed) return;
      }
      clearTimeout(timer);
      finish(loadedModal);
    };
    void load();

    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [Modal, waitForContent, attempt]);

  return {
    Modal,
    failed,
    retrying,
    retry: () => {
      if (Modal || retrying) return;
      setRetrying(true);
      setAttempt((count) => count + 1);
    },
  };
}

/** The code for a card that is here, and what the modal shows if only that code didn't load. */
export function useContent(given: CardModalProps) {
  const [Content, setContent] = useState(() => content);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { details } = given;
  const needed = details !== undefined;

  useEffect(() => {
    if (Content) return;
    let closed = false;
    const load = async () => {
      await loadContent();
      if (closed) return;
      if (content) setContent(() => content);
      // Without the card's details, wait for them. They say so themselves if they fail.
      else if (needed) await recover(true);
    };
    /** The site sent the card's details but not this code, as after a new version of the site. */
    const recover = async (gone: boolean) => {
      // The card's address opens in the new version. Reload only if the page answers. Without
      // "Try again", also reload only once, and never while the code can still come.
      const reload = attempt > 0 || (gone && !reloaded());
      const answers = reload && (await pageAnswers());
      if (closed || content) return;
      if (answers) location.reload();
      else setFailed(true);
    };
    void load();
    const timer = needed ? setTimeout(() => void recover(false), PATIENCE) : undefined;
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [Content, needed, attempt]);

  const props: CardModalProps =
    details && failed && !Content
      ? {
          ...given,
          name: details.card.name,
          details: undefined,
          status: "failed",
          message: undefined,
          onRetry: () => {
            setFailed(false);
            setAttempt((count) => count + 1);
          },
        }
      : {
          ...given,
          onRetry: () => {
            if (!Content) void loadContent();
            given.onRetry();
          },
        };
  return { Content, props };
}
