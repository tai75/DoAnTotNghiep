export default function SaveHeart({ saved }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill={saved ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8">
    <path d="M20.8 8.6c0 4.6-8.8 9.3-8.8 9.3S3.2 13.2 3.2 8.6a4.5 4.5 0 0 1 8.8-1.4 4.5 4.5 0 0 1 8.8 1.4Z" />
  </svg>
}
