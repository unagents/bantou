// Nitro の raw plugin は `.html` の import を文字列にする
declare module "*.html" {
  const text: string;
  export default text;
}
