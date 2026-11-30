const paths = {
  dashboard: "M3 3h7v9H3z M14 3h7v5h-7z M14 12h7v9h-7z M3 16h7v5H3z",
  projects: "M3 6h6l2 2h10v12H3z",
  tasks: "M3 4h5v16H3z M10 4h4v10h-4z M16 4h5v13h-5z",
  planning: "M3 6h18v15H3z M7 3v6 M17 3v6 M3 11h18",
  reports: "M5 3h10l4 4v14H5z M9 11h6 M9 15h6",
  member:
    "M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M2 21v-2c0-6 14-6 14 0v2 M17 5c4 1 4 6 0 7 M18 15q4 1 4 5",
  risks: "M12 3l10 17H2z M12 9v5 M12 16v1",
  copilot: "M12 2q1 8 9 10-8 1-9 10-2-9-10-10 8-2 10-10z",
  search: "M15 15l6 6 M17 10a7 7 0 1 0-14 0 7 7 0 0 0 14 0z",
  arrow: "M5 12h14 M14 7l5 5-5 5",
  menu: "M3 6h18 M3 12h18 M3 18h18",
  dark: "M20 14a8 8 0 0 1-10-10 9 9 0 1 0 10 10z",
  light:
    "M12 5v-3 M12 22v-3 M5 12H2 M22 12h-3 M17 12a5 5 0 1 0-10 0 5 5 0 0 0 10 0z",
  flag: "M5 21V4q4-3 8 0t7 0v10q-4 3-8 0t-7 0",
  layers: "M2 8l10-5 10 5-10 5z M3 12l9 5 9-5 M3 16l9 5 9-5",
  tick: "M4 12l5 5L20 6",
  close: "M5 5l14 14 M5 19L19 5",
  chevron: "M9 4l8 8-8 8",
  experiment:
    "M9 3h6 M10 3v6l-6 10a1 1 0 0 0 1 2h14a1 1 0 0 0 1-2L14 9V3 M7 15h10",
} as const;

export default function Icon({
  name,
  size = 18,
}: {
  name: keyof typeof paths;
  size?: number;
}) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
