"use client";

import { createContext, useContext, type ReactNode } from "react";

/** Whether this owner's videos are films. Only chooses which buttons to show; the server decides on every request. */
const Films = createContext(false);
export const FilmsProvider = ({ films, children }: { films: boolean; children: ReactNode }) => <Films.Provider value={films}>{children}</Films.Provider>;
export const useFilms = () => useContext(Films);
