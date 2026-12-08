declare module '@minecraft/server' {
  export const world: { sendMessage(message: string): void };
}

declare module 'virtual:template' {
  const template: { message: string };
  export default template;
}
