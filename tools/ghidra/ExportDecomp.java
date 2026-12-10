// Apply a validated map and write address-keyed C and a function index.
// @category FT891Study
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileOptions;
import ghidra.app.script.GhidraScript;
import ghidra.framework.Application;
import ghidra.program.model.address.Address;
import ghidra.program.model.data.ArrayDataType;
import ghidra.program.model.data.ByteDataType;
import ghidra.program.model.symbol.SourceType;

public class ExportDecomp extends GhidraScript {
    private record Row(Address address, int size, String kind, String name) {}

    @Override
    protected void run() throws Exception {
        var args = getScriptArgs();
        if (args.length == 2 && args[0].equals("map")) {
            applyMap(readMap(Path.of(args[1])));
            return;
        }
        if (args.length > 4) {
            runScript("InlineH8sx.java", new String[] {"recover", args[4], args[5], args[2], args[6]});
        }
        var named = nameFunctions(readMap(Path.of(args[0])));
        writeExport(Path.of(args[1]), Integer.parseInt(args[2]), named);
        Files.writeString(Path.of(args[3]), Application.getApplicationVersion() + "\n");
    }

    private List<Row> readMap(Path map) throws Exception {
        var rows = new ArrayList<Row>();
        for (String line : Files.readAllLines(map)) {
            var fields = line.split("\t", -1);
            rows.add(new Row(toAddr(Long.decode(fields[0])),
                fields[1].isEmpty() ? 0 : Integer.parseInt(fields[1]), fields[2], fields[3]));
        }
        return rows;
    }

    private void applyMap(List<Row> rows) throws Exception {
        var symbols = currentProgram.getSymbolTable();
        var global = currentProgram.getGlobalNamespace();
        // Label-only addresses must not accidentally name an auto-created
        // function at the same address (including aliases in erased flash).
        var landmarks = symbols.createNameSpace(global, "MapLabels", SourceType.USER_DEFINED);
        Address dataEnd = null;
        for (var row : rows) {
            monitor.checkCancelled();
            symbols.createLabel(row.address(), row.name(),
                row.kind().equals("label") ? landmarks : global, SourceType.USER_DEFINED);
            // Top-level byte arrays protect the whole data range; nested rows
            // add names, not overlapping Ghidra data items.
            if (row.kind().equals("data") && row.size() > 0 &&
                (dataEnd == null || row.address().compareTo(dataEnd) > 0)) {
                var bytes = new ArrayDataType(ByteDataType.dataType, row.size(), 1);
                dataEnd = createData(row.address(), bytes).getMaxAddress();
            }
        }
    }

    private Set<Address> nameFunctions(List<Row> rows) throws Exception {
        var named = new HashSet<Address>();
        for (var row : rows) {
            monitor.checkCancelled();
            var address = row.address();
            if (!row.kind().equals("code") || named.contains(address)) continue;
            var f = getFunctionAt(address);
            var insn = getInstructionContaining(address);
            if (f == null && getFunctionContaining(address) == null &&
                (insn == null || address.equals(insn.getAddress())) &&
                currentProgram.getListing().getDefinedDataContaining(address) == null) {
                if (getInstructionAt(address) == null) disassemble(address);
                if (getInstructionAt(address) != null) f = createFunction(address, null);
            }
            // An interior call site or branch destination remains a label.
            if (f != null) {
                f.setName(row.name(), SourceType.USER_DEFINED);
                named.add(address);
            }
        }
        return named;
    }

    private void writeExport(Path dir, int timeout, Set<Address> named) throws Exception {
        var decompiler = new DecompInterface();
        decompiler.setOptions(new DecompileOptions());
        try (var index = Files.newBufferedWriter(dir.resolve("functions.tsv"))) {
            if (!decompiler.openProgram(currentProgram)) {
                throw new IllegalStateException("Could not start the native decompiler");
            }
            index.write("address\tsize\tname\tname_source\tcallers\tstatus\tfile\n");
            var functions = currentProgram.getFunctionManager().getFunctions(true);
            while (functions.hasNext()) {
                monitor.checkCancelled();
                var f = functions.next();
                long offset = f.getEntryPoint().getOffset();
                String address = String.format(Locale.ROOT, "0x%06x", offset);
                String file = String.format(Locale.ROOT, "0x%02x/%s.c", offset >>> 16, address);
                var result = decompiler.decompileFunction(f, timeout, monitor);
                monitor.checkCancelled();
                var decompiled = result.getDecompiledFunction();
                String status = result.isTimedOut() ? "timeout" : decompiled == null ? "failed" : "ok";
                var destination = dir.resolve(file);
                Files.createDirectories(destination.getParent());
                Files.writeString(destination, status.equals("ok") ? decompiled.getC() :
                    "/* Decompilation " + status + " at " + address + ". */\n");
                index.write(String.join("\t", address, Long.toString(f.getBody().getNumAddresses()),
                    f.getName(), named.contains(f.getEntryPoint()) ? "map" : "ghidra",
                    Integer.toString(f.getCallingFunctions(monitor).size()), status, file) + "\n");
            }
        } finally {
            decompiler.dispose();
        }
    }
}
