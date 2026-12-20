import { runContractSuite, dummyCli, dummySdk, dummyNative, dummyLateStart, dummyNeverStart } from "../../src/runtime/testing/index.ts";
runContractSuite("cli dummy", dummyCli);
runContractSuite("sdk dummy", dummySdk);
runContractSuite("native-sdk dummy", dummyNative);
runContractSuite("late-start dummy", dummyLateStart);
runContractSuite("never-start dummy", dummyNeverStart);
