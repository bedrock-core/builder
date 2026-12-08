declare module '*source.json' {
  const value: { count: number };
  export default value;
}

declare module '*settings.json' {
  const value: { amount: number; message: string };
  export default value;
}
