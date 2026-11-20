if (process.argv[2] === "-t") {
  // The legacy socket server passes an explicit token.
  require("./utils/solver").main(false);
} else {
  require("./utils/analyzeCli").runAnalysis("daily");
}
