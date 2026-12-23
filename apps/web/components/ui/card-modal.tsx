"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useState } from "react";
import { Button } from "./button";
import { type ShopPrice, ShopPrices } from "./shop-prices";

type CardModalProps = {
  name: string;
  /** The selected printing, such as "CLU #141". */
  printing: string;
  /** One picture, or two when the card has a different one on each side. */
  images: { src: string; name: string }[];
  prices: ShopPrice[];
  /** Runs once the modal has finished closing. Go back to the page's own link here. */
  onClose: () => void;
};

/** Open for as long as it is rendered, so the page's address decides which card shows. */
export function CardModal({ name, printing, images, prices, onClose }: CardModalProps) {
  const [open, setOpen] = useState(true);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => setOpen(next)}
      onOpenChangeComplete={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 bg-backdrop transition-opacity duration-modal ease-modal data-ending-style:opacity-0 starting:opacity-0" />
        <Dialog.Viewport className="fixed inset-0 flex items-center justify-center p-4">
          <Dialog.Popup className="flex max-h-full w-full max-w-3xl flex-col gap-4 overflow-y-auto overscroll-contain rounded-panel border border-border bg-surface-raised p-4 text-content-primary shadow-modal transition duration-modal ease-modal data-ending-style:opacity-0 motion-safe:data-ending-style:scale-97 md:p-6 starting:opacity-0 motion-safe:starting:scale-97">
            <div className="flex items-center justify-between gap-4">
              <p className="text-label text-content-tertiary">{printing}</p>
              <Dialog.Close render={<Button variant="secondary" />}>Close</Dialog.Close>
            </div>
            <Dialog.Title className="font-title text-title">{name}</Dialog.Title>
            <div className="grid items-start gap-4 md:grid-cols-2 md:gap-6">
              {images.length > 0 && (
                <div className={`grid gap-2 ${images.length > 1 ? "grid-cols-2" : ""}`}>
                  {images.map((image) => (
                    <img
                      key={image.src}
                      src={image.src}
                      alt={image.name}
                      className="aspect-63/88 w-full rounded-card-image bg-surface-sunken object-contain"
                    />
                  ))}
                </div>
              )}
              <ShopPrices prices={prices} />
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
