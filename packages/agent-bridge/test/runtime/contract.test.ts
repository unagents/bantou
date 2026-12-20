import { runContractSuite, dummyCli, dummySdk, dummyNative } from "../../src/runtime/testing/index.ts";
runContractSuite("cli dummy", dummyCli);
runContractSuite("sdk dummy", dummySdk);
runContractSuite("native-sdk dummy", dummyNative);
