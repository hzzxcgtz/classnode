const palette = [
  { ink: '#375bb5', surface: '#f0f4ff', track: '#d8e3fc' },
  { ink: '#ae551f', surface: '#fff5ec', track: '#f9dec4' },
  { ink: '#147467', surface: '#edf9f5', track: '#ceeae1' },
  { ink: '#784ba4', surface: '#f6f1fc', track: '#e6daf4' },
  { ink: '#ac456e', surface: '#fff2f6', track: '#f5d8e4' },
  { ink: '#846817', surface: '#fff9e9', track: '#f1e6bf' },
];

export function categoryColor(index: number) {
  return palette[index % palette.length];
}
