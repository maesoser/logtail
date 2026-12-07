interface KoedaLogoProps {
  size?: number;
  className?: string;
}

// Koeda (小枝) means "little branch": a twig with a side shoot and a leaf bud.
// Drawn with currentColor so it follows the theme color of its container.
export function KoedaLogo({ size = 28, className }: KoedaLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M4.5 20C8.8 16.4 12.3 13 17.8 8.2" />
      <path d="M8.2 16.8C7.3 15 6.9 13.3 7.1 11.4" />
      <path d="M12 13.4C13.8 12.6 15.5 12.4 17.3 12.8" />
      <path d="M17.8 8.2C17.1 5.6 18.9 3.6 21.6 3.2C22 5.8 20.4 7.7 17.8 8.2Z" fill="currentColor" />
    </svg>
  );
}
