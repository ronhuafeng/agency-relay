/**
 * Long technical text wraps only between its reading units: a segment moves to the next line whole and
 * breaks inside only when it alone is wider than the line.
 */
function Segments({ parts }: { readonly parts: readonly string[] }) {
  return <>{parts.map((part, index) => <span key={index} className="text-segment">{part}</span>)}</>;
}

/** A path wraps only before "/", so a segment such as "backend-api" stays whole. */
export function PathSegments({ path }: { readonly path: string }) {
  return <Segments parts={path.split(/(?=\/)/)}/>;
}

/** An email or dotted name wraps only before "@" and after ".". */
export function AddressSegments({ address }: { readonly address: string }) {
  return <Segments parts={address.split(/(?=@)|(?<=\.)/)}/>;
}
