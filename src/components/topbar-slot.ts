// A spot in the app's top bar that the current page can fill with its own
// small actions (via createPortal), so page-level controls don't have to
// take room in the page itself. Layout provides the element; null until it
// has mounted, and on pages rendered outside Layout.
import { createContext, useContext } from 'react';

export const TopBarSlotContext = createContext<HTMLElement | null>(null);

export const useTopBarSlot = () => useContext(TopBarSlotContext);
